package com.kreativekoala.vibecoder.ui.auth

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.local.UserPreferences
import com.kreativekoala.vibecoder.data.model.User
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.toLocalUser
import com.kreativekoala.vibecoder.service.FacebookSDKHelper
import com.kreativekoala.vibecoder.service.FCMTokenManager
import com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class AuthViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val userPreferences: UserPreferences,
    private val fcmTokenManager: FCMTokenManager
) : ViewModel() {

    private companion object {
        const val TAG = "Auth"
    }

    private val _isAuthenticated = MutableStateFlow(authRepository.currentUser != null)
    val isAuthenticated: StateFlow<Boolean> = _isAuthenticated.asStateFlow()

    /** True once the auth session has been checked at least once (avoids flash of Landing screen). */
    private val _isAuthResolved = MutableStateFlow(false)
    val isAuthResolved: StateFlow<Boolean> = _isAuthResolved.asStateFlow()

    private val _currentUser = MutableStateFlow<User?>(null)
    val currentUser: StateFlow<User?> = _currentUser.asStateFlow()

    private val _isLoading = MutableStateFlow(false)
    val isLoading: StateFlow<Boolean> = _isLoading.asStateFlow()

    /** Sign-ins completed on this screen. Signing in again over a session the server refused waits for a new one (SignInScreen). */
    private val _signInsCompleted = MutableStateFlow(0)
    val signInsCompleted: StateFlow<Int> = _signInsCompleted.asStateFlow()

    private val _errorMessage = MutableStateFlow<AuthUiError?>(null)
    val errorMessage: StateFlow<AuthUiError?> = _errorMessage.asStateFlow()

    init {
        // The saved session is normally read in well under a second; never leave the screen blank if it is not.
        viewModelScope.launch {
            kotlinx.coroutines.delay(5_000)
            if (!_isAuthResolved.value) _isAuthResolved.value = true
        }
        viewModelScope.launch {
            authRepository.observeAuthState(waitForStoredSession = true).collect { authUser ->
                _isAuthenticated.value = authUser != null
                _isAuthResolved.value = true
                if (authUser != null && _currentUser.value == null) {
                    val user = authUser.toLocalUser()
                    _currentUser.value = user
                    userPreferences.saveUser(user.userId, user.displayName)
                }
            }
        }
    }

    fun signInWithGoogle(context: Context) {
        viewModelScope.launch {
            _isLoading.value = true
            _errorMessage.value = null
            try {
                val user = authRepository.signInWithGoogle(context)
                _currentUser.value = user
                userPreferences.saveUser(user.userId, user.displayName)
                fcmTokenManager.registerTokenForUser(user.userId)
                FirebaseAnalyticsHelper.logLogin("google")
                _signInsCompleted.value++
                // FacebookSDKHelper.logSignUp dedupes per install — safe to call
                // on every Google sign-in; only fires for first-time users.
                FacebookSDKHelper.logSignUp("google")
            } catch (e: Exception) {
                AuthErrors.rethrowIfCancelled(e)
                Log.d(TAG, "Google sign-in failed: ${AuthErrors.logSummary(e)}")
                _errorMessage.value = AuthErrors.uiError(e)
            } finally {
                _isLoading.value = false
            }
        }
    }

    fun signInWithEmail(email: String, password: String) {
        viewModelScope.launch {
            _isLoading.value = true
            _errorMessage.value = null
            try {
                val user = authRepository.signInWithEmail(email, password)
                _currentUser.value = user
                userPreferences.saveUser(user.userId, user.displayName)
                fcmTokenManager.registerTokenForUser(user.userId)
                FirebaseAnalyticsHelper.logLogin("email")
                _signInsCompleted.value++
            } catch (e: Exception) {
                AuthErrors.rethrowIfCancelled(e)
                Log.d(TAG, "Email sign-in failed: ${AuthErrors.logSummary(e)}")
                _errorMessage.value = AuthErrors.uiError(e)
            } finally {
                _isLoading.value = false
            }
        }
    }

    fun signUpWithEmail(email: String, password: String, displayName: String?) {
        viewModelScope.launch {
            _isLoading.value = true
            _errorMessage.value = null
            try {
                val user = authRepository.signUpWithEmail(email, password, displayName)
                _currentUser.value = user
                userPreferences.saveUser(user.userId, user.displayName)
                fcmTokenManager.registerTokenForUser(user.userId)
                FirebaseAnalyticsHelper.logSignUp("email")
                _signInsCompleted.value++
                FacebookSDKHelper.logSignUp("email")
            } catch (e: Exception) {
                AuthErrors.rethrowIfCancelled(e)
                Log.d(TAG, "Email sign-up failed: ${AuthErrors.logSummary(e)}")
                _errorMessage.value = AuthErrors.uiError(e, signUp = true)
            } finally {
                _isLoading.value = false
            }
        }
    }

    fun signOut() {
        viewModelScope.launch {
            authRepository.signOut()
            _currentUser.value = null
            userPreferences.clearUser()
        }
    }

    fun clearError() {
        _errorMessage.value = null
    }
}
