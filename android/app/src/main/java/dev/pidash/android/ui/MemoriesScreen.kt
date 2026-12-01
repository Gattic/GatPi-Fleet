package dev.pidash.android.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.pidash.android.DashViewModel
import dev.pidash.android.MEMORY_CONTENT_MAX
import dev.pidash.android.MEMORY_FACETS
import dev.pidash.android.MEMORY_TITLE_MAX
import dev.pidash.android.MEMORY_TYPES
import dev.pidash.android.MEMORY_VERIFICATIONS
import dev.pidash.android.MemoriesView
import dev.pidash.android.Memory
import dev.pidash.android.MemoryDraft
import dev.pidash.android.MemoryEdit
import dev.pidash.android.MemoryFacetValue
import dev.pidash.android.MemoryPage
import dev.pidash.android.MemoryQuery
import dev.pidash.android.MemorySort
import dev.pidash.android.RecallScope
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * What GatPi-Harness remembers about one project: a list to search, filter and sort, what a pi session would recall
 * for a prompt, and a memory added, rewritten or removed by hand.
 */
@Composable
internal fun MemoriesScreen(vm: DashViewModel, fresh: Boolean) {
    val view by vm.memories.collectAsStateWithLifecycle()
    val edit by vm.memoryEdit.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    MemoriesContent(
        view ?: return, fresh, System.currentTimeMillis(), onQuery = vm::memoryQuery, onRefresh = vm::refreshMemories, onMore = vm::moreMemories,
        // One action at a time reaches the host: the next waits for the receipt of the last.
        canChange = fresh && !busy, onAdd = { vm.editMemory() }, onEdit = vm::editMemory, onRemove = vm::confirmRemoveMemory,
    )
    edit?.let { MemoryEditDialog(it, canSave = fresh, onDraft = vm::memoryDraft, onSave = vm::saveMemory, onCancel = vm::closeMemoryEdit) }
}

/**
 * [onQuery] gets the next question, and whether it comes from typing (which waits for the text to rest). [canChange]:
 * a change could be sent now; the project's memories may still be read-only, which the page says.
 */
@Composable
internal fun MemoriesContent(
    view: MemoriesView, fresh: Boolean, now: Long, onQuery: (MemoryQuery, Boolean) -> Unit, onRefresh: () -> Unit, onMore: () -> Unit,
    canChange: Boolean = false, onAdd: () -> Unit = {}, onEdit: (Memory) -> Unit = {}, onRemove: (Memory) -> Unit = {},
) {
    val query = view.query
    val page = view.page
    val recall = query.recall
    val writable = canChange && page != null && page.error == null && view.readOnly == null
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ModeSelection(recall != null) { on -> onQuery(query.copy(recall = if (on) RecallScope.Turn else null), false) } }
        item {
            OutlinedTextField(
                value = query.text, onValueChange = { onQuery(query.copy(text = it), true) },
                modifier = Modifier.fillMaxWidth(), label = { Text(if (recall == null) "Search memories" else "Prompt to recall for") }, singleLine = recall == null, maxLines = 4,
                leadingIcon = { Icon(Icons.Filled.Search, null) },
                trailingIcon = {
                    if (query.text.isNotEmpty()) IconButton(onClick = { onQuery(query.copy(text = ""), false) }) { Icon(Icons.Filled.Close, "Clear memory search") }
                },
            )
        }
        if (recall == null) item { FindOptions(query, page) { onQuery(it, false) } }
        else {
            item { ScopeSelection(recall) { onQuery(query.copy(recall = it), false) } }
            item {
                Hint("Ranked exactly as a pi session ranks this project's memories for the prompt. A turn recalls from its semantic, procedural " +
                    "and strategic memories; /cognitive-memory from all of them. Looking here does not count as a use of a memory.")
            }
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(summary(view, now), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                IconButton(onClick = onAdd, enabled = writable) { Icon(Icons.Filled.Add, "Add a memory") }
                IconButton(onClick = onRefresh, enabled = fresh && !view.loading && query.answerable) { Icon(Icons.Filled.Refresh, "Refresh memories") }
            }
        }
        view.readOnly?.let { item { Notice("Read-only: $it.", Pi.Waiting) } }
        view.error?.let { item { Notice(it, Pi.Error) } }
        page?.error?.let { item { Notice("The memories of this project cannot be shown: $it.", Pi.Error) } }
        when {
            !query.answerable -> item { Hint("Type a prompt to see which memories a session would recall for it.") }
            page == null -> item { if (view.loading) Loading("Loading memories…") else if (view.error == null) Hint("Memories were not loaded. Refresh to try again.") }
            page.error != null -> {}
            page.savedAt == null -> item {
                SectionCard(null) {
                    Text("No memories recorded", style = MaterialTheme.typography.titleMedium)
                    Hint("GatPi-Harness writes them as pi sessions work in this project.", icon = null)
                }
            }
            view.rows.isEmpty() && !view.loading -> item {
                Hint(when {
                    recall == RecallScope.Turn -> "A session would recall nothing for this prompt when a turn starts. /cognitive-memory recalls from every memory."
                    recall != null -> "A session would recall nothing for this prompt."
                    page.total == 0 -> "The project's memory is empty."
                    else -> "No memory matches. Change the text or the filters."
                })
            }
        }
        if (query.answerable) itemsIndexed(view.rows, key = { _, memory -> memory.id }) { index, memory ->
            MemoryCard(memory, now, rank = if (recall != null) index + 1 else null, writable, onEdit = { onEdit(memory) }, onRemove = { onRemove(memory) })
        }
        if (view.remaining > 0) item {
            OutlinedButton(onClick = onMore, enabled = fresh && !view.loading, modifier = Modifier.fillMaxWidth()) {
                Text(if (view.loading) "Loading…" else "Show more · ${count(view.rows.size)} of ${count(page?.matched ?: 0)} listed")
            }
        }
    }
}

/** What the list holds, as the gateway counted it, and how fresh the project's memory is. */
private fun summary(view: MemoriesView, now: Long): String {
    val page = view.page ?: return if (view.loading) "Asking the host…" else ""
    val saved = page.savedAt ?: return ""
    val counts = if (view.query.recall != null) "${count(page.rows.size)} recalled of the ${count(page.matched)} scored · ${count(page.total)} memories"
        else listOfNotNull("${count(page.total)} ${if (page.total == 1) "memory" else "memories"}", "${count(page.matched)} match".takeIf { page.matched < page.total - page.skipped }).joinToString(" · ")
    return listOfNotNull(counts, "${count(page.skipped)} not in the harness's format".takeIf { page.skipped > 0 }, "saved ${ago(saved, now)}", "updating…".takeIf { view.loading }).joinToString(" · ")
}

private fun count(value: Int): String = "%,d".format(value)

private fun ago(at: Long, now: Long): String = if (at > now) "in ${duration(at - now)}" else "${duration(now - at)} ago"

private val STAMP: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
private fun stamp(at: Long, now: Long): String = "${ago(at, now)} (${Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()).format(STAMP)})"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ModeSelection(recall: Boolean, onRecall: (Boolean) -> Unit) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        SegmentedButton(selected = !recall, onClick = { onRecall(false) }, shape = SegmentedButtonDefaults.itemShape(0, 2)) { Text("Find") }
        SegmentedButton(selected = recall, onClick = { onRecall(true) }, shape = SegmentedButtonDefaults.itemShape(1, 2)) { Text("Recall") }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScopeSelection(scope: RecallScope, onScope: (RecallScope) -> Unit) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        RecallScope.entries.forEachIndexed { index, option ->
            SegmentedButton(selected = option == scope, onClick = { onScope(option) }, shape = SegmentedButtonDefaults.itemShape(index, RecallScope.entries.size)) { Text(option.label) }
        }
    }
}

/** The order of the list, and one chip per facet with the value it is narrowed to. */
@Composable
private fun FindOptions(query: MemoryQuery, page: MemoryPage?, onQuery: (MemoryQuery) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Choice("Sort: ${query.sort.label}", selected = false, options = MemorySort.entries.map { it to it.label }, chosen = query.sort) { onQuery(query.copy(sort = it)) }
        for ((facet, name) in MEMORY_FACETS) {
            val active = query.filters[facet]
            val values = page?.facets?.get(facet).orEmpty()
            // A filter that finds nothing has no value left to list, and still has to be removable.
            val listed = if (active != null && values.none { it.value == active }) listOf(MemoryFacetValue(active, 0)) + values else values
            Choice(
                if (active == null) name else "$name: $active", selected = active != null, chosen = active,
                options = listOf<Pair<String?, String>>(null to "Any ${name.lowercase()}") + listed.map { it.value to "${it.value} · ${count(it.count)}" },
            ) { value -> onQuery(query.copy(filters = if (value == null) query.filters - facet else query.filters + (facet to value))) }
        }
    }
}

/** A chip that opens a menu of [options] (a value and its label) and reports the one chosen. */
@Composable
private fun <T> Choice(label: String, selected: Boolean, options: List<Pair<T, String>>, chosen: T, onChoose: (T) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Box {
        FilterChip(selected = selected, onClick = { open = true }, label = { Text(label, maxLines = 1) }, trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null, Modifier.size(18.dp)) })
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for ((value, text) in options) {
                DropdownMenuItem(
                    text = { Text(text, color = if (value == chosen) MaterialTheme.colorScheme.primary else Color.Unspecified) },
                    onClick = { open = false; onChoose(value) },
                )
            }
        }
    }
}

private fun verificationColor(verification: String): Color = when (verification) {
    "verified" -> Pi.Working
    "corroborated" -> Pi.Text
    "speculative", "stale" -> Pi.Waiting
    "contradicted" -> Pi.Error
    else -> Pi.Muted
}

/**
 * One memory: what it is and its text, cut short until it is tapped; then everything known about it, and the ways
 * to change it. [rank] is its place in a recall.
 */
@Composable
private fun MemoryCard(memory: Memory, now: Long, rank: Int?, writable: Boolean, onEdit: () -> Unit, onRemove: () -> Unit) {
    var open by rememberSaveable(memory.id) { mutableStateOf(false) }
    Card(onClick = { open = !open }, modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (rank != null) Text("#$rank", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                Surface(shape = CircleShape, color = Pi.Violet.copy(alpha = 0.14f), contentColor = Pi.Violet) {
                    Text(memory.type.uppercase(), Modifier.padding(horizontal = 8.dp, vertical = 3.dp), style = MaterialTheme.typography.labelSmall)
                }
                Text(memory.title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, maxLines = if (open) 4 else 1, overflow = TextOverflow.Ellipsis)
                Text(duration((now - memory.updatedAt).coerceAtLeast(0)), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.surfaceContainerLowest) {
                // Text a session wrote: shown as it is, never as Markdown.
                val text = memory.content.ifEmpty { "No text" }
                if (open) SelectionContainer { Text(text, Modifier.padding(10.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall) }
                else Text(text, Modifier.padding(10.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (memory.score != null) Stat("Score", "%.3f".format(memory.score), Modifier.weight(1f), MaterialTheme.colorScheme.primary)
                Stat("Verification", memory.verification, Modifier.weight(1.4f), verificationColor(memory.verification))
                Stat("Confidence", "%.2f".format(memory.confidence), Modifier.weight(1f))
                Stat("Recalled", if (memory.recalls > 0) "${count(memory.recalls)}×" else null, Modifier.weight(1f))
            }
            if (open) {
                MemoryDetails(memory, now)
                if (memory.clipped) Hint("Part of this memory is longer than the phone shows, so it can be removed but not edited here.")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onEdit, enabled = writable && !memory.clipped, modifier = Modifier.weight(1f)) { Text("Edit") }
                    OutlinedButton(onClick = onRemove, enabled = writable, modifier = Modifier.weight(1f)) { Text("Remove") }
                }
            }
        }
    }
}

/** One of [options], chosen by its chip. [chosen] is listed even when it is none of them: a memory may say what a person cannot choose. */
@Composable
private fun Chips(label: String, options: List<String>, chosen: String, enabled: Boolean, onChoose: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (option in if (chosen in options) options else options + chosen) {
                FilterChip(selected = option == chosen, onClick = { onChoose(option) }, enabled = enabled, label = { Text(option, maxLines = 1) })
            }
        }
    }
}

/**
 * The form a memory is written or rewritten in. Nothing is kept until it is saved; what the host refuses stays
 * in the form with the reason.
 */
@Composable
internal fun MemoryEditDialog(edit: MemoryEdit, canSave: Boolean, onDraft: (MemoryDraft) -> Unit, onSave: () -> Unit, onCancel: () -> Unit) {
    val draft = edit.draft
    val open = !edit.saving
    AlertDialog(
        onDismissRequest = { if (open) onCancel() },
        title = { Text(if (edit.memory == null) "Add a memory" else "Edit memory") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Chips("Kind", MEMORY_TYPES, draft.type, open) { onDraft(draft.copy(type = it)) }
                OutlinedTextField(
                    value = draft.title, onValueChange = { onDraft(draft.copy(title = it.replace("\n", " ").take(MEMORY_TITLE_MAX))) }, enabled = open,
                    modifier = Modifier.fillMaxWidth(), label = { Text("Title") }, singleLine = true,
                )
                OutlinedTextField(
                    value = draft.content, onValueChange = { onDraft(draft.copy(content = it.take(MEMORY_CONTENT_MAX))) }, enabled = open,
                    modifier = Modifier.fillMaxWidth(), label = { Text("Text") }, minLines = 4, maxLines = 10,
                    supportingText = { Text("${count(draft.content.length)} of ${count(MEMORY_CONTENT_MAX)} characters") },
                )
                OutlinedTextField(
                    value = draft.tags, onValueChange = { onDraft(draft.copy(tags = it.replace("\n", " "))) }, enabled = open,
                    modifier = Modifier.fillMaxWidth(), label = { Text("Tags") }, singleLine = true, supportingText = { Text("Words, apart by blanks or commas") },
                )
                Chips("How well founded", MEMORY_VERIFICATIONS, draft.verification, open) { onDraft(draft.copy(verification = it)) }
                Column {
                    Text("Confidence ${"%.2f".format(draft.confidence)}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    // Twenty steps of 0.05; a memory keeps a confidence between two of them until the slider is moved.
                    Slider(value = draft.confidence.toFloat(), onValueChange = { onDraft(draft.copy(confidence = Math.round(it * 20) / 20.0)) }, enabled = open, steps = 19)
                }
                edit.error?.let { Notice(it, Pi.Error) }
                if (edit.saving) Loading("Saving…")
            }
        },
        confirmButton = { TextButton(onClick = onSave, enabled = canSave && open) { Text("Save") } },
        dismissButton = { OutlinedButton(onClick = onCancel, enabled = open) { Text("Cancel") } },
        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
    )
}

@Composable
private fun MemoryDetails(memory: Memory, now: Long) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    val facts = listOfNotNull(
        "Updated" to stamp(memory.updatedAt, now),
        "Created" to stamp(memory.createdAt, now),
        "Recalled" to (memory.recalledAt?.let { "${count(memory.recalls)}× · last ${stamp(it, now)}" } ?: "never"),
        memory.expiresAt?.let { (if (it > now) "Expires" else "Expired") to stamp(it, now) },
        "Source" to memory.source,
        "Architecture" to "%.2f".format(memory.architectureWeight) + if (memory.speculative) " · speculative" else "",
        memory.tags.takeIf { it.isNotEmpty() }?.let { "Tags" to it.joinToString("  ") },
        memory.paths.takeIf { it.isNotEmpty() }?.let { "Paths" to it.joinToString("\n") },
        memory.symbols.takeIf { it.isNotEmpty() }?.let { "Symbols" to it.joinToString("  ") },
        memory.factors?.let { f ->
            "Score from" to listOfNotNull(
                "semantic %.2f".format(f.semantic), "symbolic %.2f".format(f.symbolic), "recency %.2f".format(f.recency), "recalled %.2f".format(f.accessRecency),
                "confidence %.2f".format(f.confidence), "verification %.2f".format(f.verification), "usage %.2f".format(f.usage), "architecture %.2f".format(f.architecture),
                "speculative ×${f.speculativePenalty}".takeIf { f.speculativePenalty != 1.0 }, "expired ×${f.stalePenalty}".takeIf { f.stalePenalty != 1.0 },
            ).joinToString(" · ")
        },
        "Id" to memory.id,
    )
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for ((label, value) in facts) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(label, Modifier.weight(0.3f), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(value, Modifier.weight(0.7f), style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}
