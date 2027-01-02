package com.kreativekoala.vibecoder.di

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.preferencesDataStore
import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.data.remote.AccessTokenProvider
import com.kreativekoala.vibecoder.data.remote.AuthInterceptor
import com.kreativekoala.vibecoder.data.remote.NetworkConfig
import com.kreativekoala.vibecoder.data.remote.OfflineInterceptor
import com.kreativekoala.vibecoder.data.remote.SuggestionApi
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.util.Constants
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.postgrest.Postgrest
import okhttp3.OkHttpClient
import okhttp3.Interceptor
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.util.concurrent.TimeUnit
import javax.inject.Singleton

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "vibebuild_prefs")

@Module
@InstallIn(SingletonComponent::class)
object AppModule {

    @Provides
    @Singleton
    fun provideGson(): Gson = GsonBuilder()
        .setLenient()
        .create()

    @Provides
    @Singleton
    fun provideSupabaseClient(): SupabaseClient {
        return createSupabaseClient(
            supabaseUrl = Constants.SUPABASE_URL,
            supabaseKey = Constants.SUPABASE_ANON_KEY
        ) {
            install(Auth)
            install(Postgrest)
        }
    }

    @Provides
    @Singleton
    fun provideAccessTokenProvider(supabase: SupabaseClient): AccessTokenProvider =
        com.kreativekoala.vibecoder.data.remote.SupabaseAccessTokenProvider(supabase)

    @Provides
    @Singleton
    fun provideOkHttpClient(authInterceptor: AuthInterceptor, @ApplicationContext context: Context): OkHttpClient =
        buildOkHttpClient(authInterceptor, OfflineInterceptor.forContext(context), BuildConfig.DEBUG)

    /** See [NetworkConfig]: no request log in release, a 10 s connect timeout, read and write timeouts as before. */
    internal fun buildOkHttpClient(authInterceptor: Interceptor, offline: Interceptor, debug: Boolean): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor(offline)
            .addInterceptor(authInterceptor)
            .addInterceptor(NetworkConfig.loggingInterceptor(debug))
            .addInterceptor(com.kreativekoala.vibecoder.FailureReporterInterceptor())
            .connectTimeout(NetworkConfig.CONNECT_TIMEOUT_S, TimeUnit.SECONDS)
            .readTimeout(180, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()

    @Provides
    @Singleton
    fun provideRetrofit(okHttpClient: OkHttpClient, gson: Gson): Retrofit {
        return Retrofit.Builder()
            .baseUrl(Constants.BASE_URL)
            .client(okHttpClient)
            .addConverterFactory(GsonConverterFactory.create(gson))
            .build()
    }

    @Provides
    @Singleton
    fun provideVibeBuildApi(retrofit: Retrofit): VibeBuildApi {
        return retrofit.create(VibeBuildApi::class.java)
    }

    @Provides
    @Singleton
    fun provideSuggestionApi(retrofit: Retrofit): SuggestionApi {
        return retrofit.create(SuggestionApi::class.java)
    }

    @Provides
    @Singleton
    fun provideDataStore(@ApplicationContext context: Context): DataStore<Preferences> {
        return context.dataStore
    }
}
