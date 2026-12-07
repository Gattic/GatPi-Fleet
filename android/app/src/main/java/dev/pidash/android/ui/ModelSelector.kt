package dev.pidash.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import dev.pidash.android.SuggestionModelView

/** Which catalogue the picker offers: the session's scoped models, or every model the host can switch to. */
internal enum class ModelScope { Scoped, All }

/** Match every search word in any order, so "sol 6.1" finds "gpt-6.1-sol". */
internal fun modelSuggestions(models: List<String>, query: String): List<String> {
    if (query.isBlank()) return models
    val words = query.trim().split(Regex("\\s+"))
    return models.filter { model -> words.all { model.contains(it, ignoreCase = true) } }
}

@Composable
internal fun ModelSelector(
    sessionId: String,
    currentModel: String?,
    models: List<String>,
    allModels: List<String>,
    enabled: Boolean,
    onSelect: (String) -> Unit,
) {
    // Dispose the popup's remembered exit transition too, not only the query, when its session changes.
    key(sessionId, currentModel) { ModelSearchField(currentModel, models, allModels, enabled, onSelect) }
}

/**
 * Which model suggests the next prompt, as session [sessionId] said in [view] (null until it is asked), chosen among
 * [models]. The choice is saved for every session on the session's host and leaves the session's own model alone.
 */
@Composable
internal fun SuggestionModelCard(sessionId: String, view: SuggestionModelView?, models: List<String>, enabled: Boolean, onRetry: () -> Unit, onSelect: (String) -> Unit) {
    SectionCard("Prompt suggestions") {
        Hint("The model that suggests your next prompt. Choosing one saves it for every session on this host; the session's own model stays as it is.")
        val error = view?.error
        when {
            error != null -> {
                Notice(error, Pi.Error)
                TextButton(onClick = onRetry) { Text("Try again") }
            }
            view == null || !view.answered -> Loading("Asking the session which model it uses…")
            else -> ModelSelector(sessionId, view.model, models, emptyList(), enabled && !view.loading, onSelect)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ModelSearchField(currentModel: String?, models: List<String>, allModels: List<String>, enabled: Boolean, onSelect: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    // A host that reports no separate catalogue already offers every model it can switch to.
    var scope by remember { mutableStateOf(ModelScope.Scoped) }
    var expanded by remember { mutableStateOf(false) }
    val offered = if (scope == ModelScope.All && allModels.isNotEmpty()) allModels else models
    val suggestions = remember(offered, query) { modelSuggestions(offered, query) }
    val focus = LocalFocusManager.current
    LaunchedEffect(enabled) { if (!enabled) expanded = false }

    Column {
        if (allModels.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(
                    selected = scope == ModelScope.Scoped,
                    onClick = { scope = ModelScope.Scoped },
                    enabled = enabled,
                    label = { Text("Scoped") },
                )
                FilterChip(
                    selected = scope == ModelScope.All,
                    onClick = { scope = ModelScope.All },
                    enabled = enabled,
                    label = { Text("All models") },
                )
            }
        }
        ExposedDropdownMenuBox(
            expanded = expanded && enabled,
            onExpandedChange = { expanded = it && enabled },
            modifier = Modifier.fillMaxWidth(),
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it; expanded = true },
                modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryEditable, enabled),
                enabled = enabled,
                singleLine = true,
                label = { Text("Search models") },
                placeholder = { Text("Model name or provider") },
                supportingText = { Text("Current: ${currentModel ?: "not selected"}") },
                trailingIcon = {
                    Row {
                        if (query.isNotEmpty()) {
                            IconButton(onClick = { query = ""; expanded = true }, enabled = enabled) {
                                Icon(Icons.Filled.Close, "Clear model search")
                            }
                        }
                        ExposedDropdownMenuDefaults.TrailingIcon(
                            expanded = expanded && enabled,
                            modifier = Modifier.menuAnchor(ExposedDropdownMenuAnchorType.SecondaryEditable, enabled),
                        )
                    }
                },
            )
            ExposedDropdownMenu(
                expanded = expanded && enabled,
                onDismissRequest = { expanded = false },
                modifier = Modifier.heightIn(max = 280.dp),
            ) {
                if (suggestions.isEmpty()) {
                    DropdownMenuItem(
                        text = { Text(if (offered.isEmpty()) "No models available for this session" else "No matching models") },
                        onClick = {},
                        enabled = false,
                    )
                }
                suggestions.forEach { model ->
                    DropdownMenuItem(
                        text = { Text(model) },
                        onClick = {
                            expanded = false
                            query = ""
                            focus.clearFocus()
                            onSelect(model)
                        },
                        enabled = enabled,
                    )
                }
            }
        }
    }
}
