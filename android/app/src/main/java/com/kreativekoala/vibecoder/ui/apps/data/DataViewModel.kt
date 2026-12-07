package com.kreativekoala.vibecoder.ui.apps.data

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.repository.DataRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

@HiltViewModel
class DataViewModel @Inject constructor(
    dataRepository: DataRepository
) : ViewModel() {
    val controller = DataViewController(api = dataRepository, scope = viewModelScope)
}
