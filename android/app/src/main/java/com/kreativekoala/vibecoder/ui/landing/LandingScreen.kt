package com.kreativekoala.vibecoder.ui.landing

import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.sp
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.testTag
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.theme.*

@Composable
fun LandingScreen(
    /** Get started; [idea] is what was typed in the box (blank when nothing). */
    onGetStarted: (idea: String) -> Unit,
    onSignIn: (idea: String) -> Unit
) {
    val scrollState = rememberScrollState()
    // The idea can be typed before sign-up (activation push 2026-12-27): it is kept on the phone and built right after sign-in.
    var idea by rememberSaveable { mutableStateOf("") }
    val onIdeaChange: (String) -> Unit = { new ->
        val limited = com.kreativekoala.vibecoder.ui.create.PromptLimit.apply(idea, new).text
        if (idea.isBlank() && limited.isNotBlank()) com.kreativekoala.vibecoder.analytics.ActivationSteps.step(com.kreativekoala.vibecoder.analytics.ActivationSteps.IDEA_TYPED)
        idea = limited
    }

    // Animated gradient shift
    val infiniteTransition = rememberInfiniteTransition(label = "gradient")
    val animatedOffset by infiniteTransition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(4000, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "gradientShift"
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        DarkSurfaceVariant.copy(alpha = 0.6f + animatedOffset * 0.4f),
                        DarkSurface,
                        DarkBackground
                    )
                )
            )
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .imePadding(),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // The page scrolls; the call to action below it stays on screen so nobody has to scroll to find "Get started".
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(scrollState),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Spacer(modifier = Modifier.height(32.dp))

                // Hero Section, with the box to describe the app
                HeroSection(idea = idea, onIdeaChange = onIdeaChange)

                Spacer(modifier = Modifier.height(32.dp))

                // Example apps: a tap puts the example in the box
                ExampleAppsSection(onExample = { text ->
                    com.kreativekoala.vibecoder.analytics.ActivationSteps.tap(com.kreativekoala.vibecoder.analytics.ActivationSteps.EXAMPLE_TAP)
                    onIdeaChange(text)
                })

                Spacer(modifier = Modifier.height(40.dp))

                // How it works
                HowItWorksSection()

                Spacer(modifier = Modifier.height(24.dp))
            }

            HorizontalDivider(color = DarkBorder)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(DarkBackground)
                    .padding(top = 16.dp, bottom = 12.dp)
            ) {
                CTASection(onGetStarted = { onGetStarted(idea.trim()) }, onSignIn = { onSignIn(idea.trim()) })
            }
        }
    }
}

@Composable
private fun HeroSection(idea: String, onIdeaChange: (String) -> Unit) {
    Column(
        modifier = Modifier.padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // Animated logo
        Box(
            modifier = Modifier
                .size(80.dp)
                .clip(RoundedCornerShape(20.dp))
                .background(
                    Brush.linearGradient(
                        colors = listOf(VibePurple, VibePurpleLight, VibeBlue)
                    )
                ),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Default.Code,
                contentDescription = null,
                modifier = Modifier.size(40.dp),
                tint = Color.White
            )
        }

        Spacer(modifier = Modifier.height(20.dp))

        Text(
            text = stringResource(R.string.app_name),
            fontSize = 36.sp,
            fontWeight = FontWeight.Bold,
            color = TextPrimary
        )

        Spacer(modifier = Modifier.height(8.dp))

        Text(
            text = stringResource(R.string.landing_hero_subtitle),
            fontSize = 18.sp,
            color = TextSecondary,
            textAlign = TextAlign.Center,
            lineHeight = 26.sp
        )

        Spacer(modifier = Modifier.height(24.dp))

        // The describe box (the Create screen's words): what is typed here is built right after sign-up
        Text(
            text = stringResource(R.string.create_title),
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            color = TextPrimary,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(10.dp))
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            color = DarkSurfaceVariant.copy(alpha = 0.7f),
            border = ButtonDefaults.outlinedButtonBorder(enabled = true).copy(
                brush = Brush.linearGradient(
                    listOf(VibePurple.copy(alpha = 0.4f), VibeBlue.copy(alpha = 0.4f))
                )
            )
        ) {
            TextField(
                value = idea,
                onValueChange = onIdeaChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 96.dp)
                    .testTag("landing_idea"),
                placeholder = {
                    Text(
                        text = stringResource(R.string.create_prompt_placeholder),
                        color = TextTertiary
                    )
                },
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = Color.Transparent,
                    unfocusedContainerColor = Color.Transparent,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                    cursorColor = VibePurple,
                    focusedTextColor = TextPrimary,
                    unfocusedTextColor = TextPrimary
                )
            )
        }
    }
}

@Composable
private fun HowItWorksSection() {
    Column(
        modifier = Modifier.padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = stringResource(R.string.landing_how_it_works_title),
            fontSize = 22.sp,
            fontWeight = FontWeight.Bold,
            color = TextPrimary
        )

        Spacer(modifier = Modifier.height(24.dp))

        val steps = listOf(
            Triple(Icons.Default.Edit, stringResource(R.string.landing_step_describe_title), stringResource(R.string.landing_step_describe_desc)),
            Triple(Icons.Default.AutoAwesome, stringResource(R.string.landing_step_generate_title), stringResource(R.string.landing_step_generate_desc)),
            Triple(Icons.Default.Visibility, stringResource(R.string.landing_step_preview_title), stringResource(R.string.landing_step_preview_desc)),
            Triple(Icons.Default.Rocket, stringResource(R.string.landing_step_deploy_title), stringResource(R.string.landing_step_deploy_desc))
        )

        steps.forEachIndexed { index, (icon, title, desc) ->
            StepCard(
                stepNumber = index + 1,
                icon = icon,
                title = title,
                description = desc
            )
            if (index < steps.size - 1) {
                // Connector line
                Box(
                    modifier = Modifier
                        .width(2.dp)
                        .height(20.dp)
                        .background(VibePurple.copy(alpha = 0.3f))
                )
            }
        }
    }
}

@Composable
private fun StepCard(
    stepNumber: Int,
    icon: ImageVector,
    title: String,
    description: String
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = DarkSurfaceVariant.copy(alpha = 0.5f)
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Step number with icon
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(VibePurple.copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    modifier = Modifier.size(24.dp),
                    tint = VibePurple
                )
            }

            Spacer(modifier = Modifier.width(16.dp))

            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "$stepNumber.",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                        color = VibePurple
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = title,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TextPrimary
                    )
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = description,
                    fontSize = 13.sp,
                    color = TextSecondary
                )
            }
        }
    }
}

@Composable
private fun ExampleAppsSection(onExample: (String) -> Unit) {
    Column(
        modifier = Modifier.padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = stringResource(R.string.suggestions_header),
            fontSize = 22.sp,
            fontWeight = FontWeight.Bold,
            color = TextPrimary
        )

        Spacer(modifier = Modifier.height(20.dp))

        val examples = listOf(
            Triple(Icons.Default.Cloud, stringResource(R.string.landing_example_weather_title), stringResource(R.string.landing_example_weather_desc)),
            Triple(Icons.Default.SportsEsports, stringResource(R.string.landing_example_memory_title), stringResource(R.string.landing_example_memory_desc)),
            Triple(Icons.Default.Calculate, stringResource(R.string.landing_example_budget_title), stringResource(R.string.landing_example_budget_desc)),
            Triple(Icons.Default.Timer, stringResource(R.string.landing_example_pomodoro_title), stringResource(R.string.landing_example_pomodoro_desc)),
            Triple(Icons.Default.Quiz, stringResource(R.string.landing_example_quiz_title), stringResource(R.string.landing_example_quiz_desc)),
            Triple(Icons.Default.FitnessCenter, stringResource(R.string.landing_example_workout_title), stringResource(R.string.landing_example_workout_desc))
        )

        // 2-column grid
        examples.chunked(2).forEach { row ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                row.forEach { (icon, title, desc) ->
                    ExampleAppCard(
                        icon = icon,
                        title = title,
                        description = desc,
                        onClick = { onExample(LandingExamples.idea(title, desc)) },
                        modifier = Modifier.weight(1f)
                    )
                }
                // Fill remaining space if odd number
                if (row.size == 1) {
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

@Composable
private fun ExampleAppCard(
    icon: ImageVector,
    title: String,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        onClick = onClick,
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = DarkSurfaceVariant.copy(alpha = 0.6f)
    ) {
        Column(
            modifier = Modifier.padding(14.dp)
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                modifier = Modifier.size(28.dp),
                tint = VibePurpleLight
            )
            Spacer(modifier = Modifier.height(10.dp))
            Text(
                text = title,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = TextPrimary,
                maxLines = 1
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = description,
                fontSize = 11.sp,
                color = TextSecondary,
                maxLines = 2,
                lineHeight = 15.sp
            )
        }
    }
}

@Composable
private fun CTASection(
    onGetStarted: () -> Unit,
    onSignIn: () -> Unit
) {
    Column(
        modifier = Modifier.padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // Primary CTA
        Button(
            onClick = onGetStarted,
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp),
            shape = RoundedCornerShape(10.dp),
            colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
        ) {
            Icon(
                imageVector = Icons.Default.AutoAwesome,
                contentDescription = null,
                modifier = Modifier.size(20.dp)
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = stringResource(R.string.landing_cta_get_started),
                fontSize = 17.sp,
                fontWeight = FontWeight.SemiBold
            )
        }

        Spacer(modifier = Modifier.height(12.dp))

        // Secondary CTA
        TextButton(onClick = onSignIn) {
            Text(
                text = stringResource(R.string.landing_cta_sign_in),
                color = TextSecondary,
                fontSize = 14.sp
            )
        }

        Spacer(modifier = Modifier.height(16.dp))

        // Trust indicators
        Row(
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            TrustBadge(icon = Icons.Default.Bolt, text = stringResource(R.string.landing_trust_badge_instant))
            TrustBadge(icon = Icons.Default.Lock, text = stringResource(R.string.landing_trust_badge_secure))
            TrustBadge(icon = Icons.Default.CreditCardOff, text = stringResource(R.string.landing_trust_badge_no_card))
        }
    }
}

@Composable
private fun TrustBadge(icon: ImageVector, text: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            modifier = Modifier.size(14.dp),
            tint = VibeGreen
        )
        Text(
            text = text,
            fontSize = 12.sp,
            color = TextTertiary
        )
    }
}

/** What a landing example card puts in the box: its own (translated) title and line, e.g. "Memory Game: Fun card-matching game with animations". */
internal object LandingExamples {
    fun idea(title: String, description: String): String = "${title.trim()}: ${description.trim()}"
}
