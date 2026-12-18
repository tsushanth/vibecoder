package com.kreativekoala.vibecoder.ui.create

import com.google.gson.Gson
import com.google.gson.reflect.TypeToken

/** The changes under a finished build, as text for the chat snapshot. Anything unreadable reads as no changes. */
object TurnStore {
    private const val KEEP = 20
    private val gson = Gson()

    fun write(turns: List<TweakTurn>): String = gson.toJson(turns.takeLast(KEEP))

    fun read(text: String?): List<TweakTurn> {
        if (text.isNullOrBlank()) return emptyList()
        return try {
            val type = object : TypeToken<List<TweakTurn?>>() {}.type
            val list: List<TweakTurn?>? = gson.fromJson(text, type)
            list.orEmpty().filterNotNull().filter { (it.text as String?) != null }
        } catch (e: Exception) {
            emptyList()
        }
    }
}
