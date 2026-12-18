package com.kreativekoala.vibecoder.ui.apps.visitors

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.model.AppAnalyticsResponse
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import retrofit2.HttpException
import javax.inject.Inject

sealed class VisitorsState {
    data object Loading : VisitorsState()
    /** Not the creator's project, or signed out: the card is not shown. */
    data object Hidden : VisitorsState()
    data object Error : VisitorsState()
    data class Ready(val data: AppAnalyticsResponse) : VisitorsState()
}

@HiltViewModel
class VisitorsViewModel @Inject constructor(private val api: VibeBuildApi) : ViewModel() {
    private val _state = MutableStateFlow<VisitorsState>(VisitorsState.Loading)
    val state: StateFlow<VisitorsState> = _state.asStateFlow()
    private var job: Job? = null

    fun load(projectId: String, days: Int) {
        job?.cancel()
        _state.value = VisitorsState.Loading
        job = viewModelScope.launch { _state.value = fetch(projectId, days) }
    }

    private suspend fun fetch(projectId: String, days: Int): VisitorsState = try {
        val r = api.getAppAnalytics(projectId, days)
        if (r.isComplete) VisitorsState.Ready(r) else VisitorsState.Error
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        stateFor(e.code())
    } catch (e: Exception) {
        VisitorsState.Error
    }

    companion object {
        fun stateFor(httpCode: Int): VisitorsState = if (httpCode == 401 || httpCode == 404) VisitorsState.Hidden else VisitorsState.Error
    }
}
