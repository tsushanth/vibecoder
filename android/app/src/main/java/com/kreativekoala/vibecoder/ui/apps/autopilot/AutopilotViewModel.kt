package com.kreativekoala.vibecoder.ui.apps.autopilot

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.repository.AutopilotRepository
import com.kreativekoala.vibecoder.util.AppLanguage
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

@HiltViewModel
class AutopilotViewModel @Inject constructor(repository: AutopilotRepository) : ViewModel() {
    // The proposal is written in the real UI language, like the idea chips (#392).
    val controller = AutopilotController(api = repository, scope = viewModelScope, lang = { AppLanguage.chips() })
}
