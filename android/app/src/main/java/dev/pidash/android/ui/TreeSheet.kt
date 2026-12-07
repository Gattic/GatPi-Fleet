package dev.pidash.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.pidash.android.DashViewModel
import dev.pidash.android.Session
import dev.pidash.android.TREE_INSTRUCTIONS_MAX
import dev.pidash.android.TREE_LABEL_MAX
import dev.pidash.android.TreeFilter
import dev.pidash.android.TreeLine
import dev.pidash.android.TreeRow
import dev.pidash.android.TreeView
import dev.pidash.android.treeLines

/**
 * pi's /tree for the phone: the session's entries under one of its filters, the branch it is on first, and what
 * follows a row put away. Choosing an entry shows its text and offers to go there, summarizing the branch left when
 * asked, and to label it. Nothing is sent as a prompt; going to a prompt puts its text back in the draft.
 */
@Composable
internal fun TreeCard(vm: DashViewModel, session: Session, canMove: Boolean, canLabel: Boolean, onPrompt: () -> Unit) {
    val view by vm.tree.collectAsStateWithLifecycle()
    val open = view?.takeIf { it.sessionId == session.id }
    SectionCard("Session tree") {
        Hint("pi's /tree: where this session has been, and how to go back to another point of it. Going to a prompt puts its text in the draft; nothing is sent until you send it.")
        FilledTonalButton(onClick = { vm.openTree(session) }) { Text("Open session tree") }
        // A move needs an idle session; looking and labelling do not.
        if (!canMove) Hint("The session cannot move in its tree now: it is not idle, or the app is not connected. Its entries can still be read and labelled.")
    }
    if (open != null) TreeSheet(open, canMove, canLabel, vm, session, onPrompt)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TreeSheet(view: TreeView, canMove: Boolean, canLabel: Boolean, vm: DashViewModel, session: Session, onPrompt: () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = { vm.closeTree() },
        sheetState = rememberBottomSheetState(initialValue = SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded)),
        dragHandle = null,
    ) {
        Surface(Modifier.fillMaxSize()) {
            TreeSheetContent(
                view, canMove, canLabel,
                onClose = { vm.closeTree() }, onFilter = { vm.treeFilter(session, it) }, onRefresh = { vm.refreshTree(session) },
                onOpen = { vm.openTreeEntry(session, it) }, onBack = { vm.closeTreeEntry() },
                onGo = { summarize, instructions -> vm.treeGo(session, summarize, instructions, onPrompt) },
                onLabel = { vm.treeLabel(session, it) },
            )
        }
    }
}

/**
 * What the sheet shows: the listed entries, or one entry's text and what may be done with it. [canMove] says
 * whether the session may move in its tree at all, [canLabel] whether an entry may be labelled; [onGo] asks the
 * session to move, summarizing the branch it leaves when asked.
 */
@Composable
internal fun ColumnScope.TreeSheetContent(
    view: TreeView, canMove: Boolean, canLabel: Boolean,
    onClose: () -> Unit, onFilter: (TreeFilter) -> Unit, onRefresh: () -> Unit,
    onOpen: (TreeRow) -> Unit, onBack: () -> Unit, onGo: (Boolean, String) -> Unit, onLabel: (String) -> Unit,
) {
    Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Session tree", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            TextButton(onClick = onClose) { Text("Close") }
        }
        val entry = view.entry
        if (entry == null) TreeList(view, onFilter, onRefresh, onOpen) else TreeEntryPage(view, entry, canMove, canLabel, onBack, onGo, onLabel)
    }
}

/** The listed entries: what pi's /tree shows, narrowed by a filter and by words, with what follows a folded row put away. */
@Composable
private fun ColumnScope.TreeList(
    view: TreeView,
    onFilter: (TreeFilter) -> Unit, onRefresh: () -> Unit, onOpen: (TreeRow) -> Unit,
) {
    var query by rememberSaveable(view.sessionId) { mutableStateOf("") }
    var folded by rememberSaveable(view.sessionId) { mutableStateOf(setOf<String>()) }
    val tree = view.tree
    val lines = remember(tree, query, folded) { tree?.let { treeLines(it.rows, query, folded) } ?: emptyList() }
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TreeFilter.entries.forEach { filter ->
            FilterChip(selected = filter == view.filter, onClick = { onFilter(filter) }, enabled = !view.loading, label = { Text(filter.label, maxLines = 1) })
        }
    }
    OutlinedTextField(
        value = query, onValueChange = { query = it }, modifier = Modifier.fillMaxWidth().testTag("tree-search"),
        label = { Text("Find in the tree") }, singleLine = true, leadingIcon = { Icon(Icons.Filled.Search, null) },
        trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { query = "" }) { Icon(Icons.Filled.Close, "Clear the search") } },
    )
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            when {
                // Without a tree the list below says it is loading.
                tree == null -> ""
                view.loading -> "Loading the tree…"
                tree.limited -> "Showing the newest %,d of %,d entries under this filter".format(tree.rows.size, tree.matched)
                else -> "%,d entries under this filter".format(tree.matched)
            },
            Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        IconButton(onClick = onRefresh, enabled = !view.loading) { Icon(Icons.Filled.Refresh, "Refresh the tree") }
    }
    view.error?.let { Notice(it, Pi.Error) }
    when {
        tree == null -> if (view.loading) Loading("Loading the tree…") else if (view.error == null) Hint("The tree was not loaded. Refresh to try again.")
        lines.isEmpty() -> Hint(if (query.isBlank()) "No entry is listed under this filter." else "No entry matches \"$query\".")
        else -> {
            val state = rememberLazyListState()
            // Opening the sheet where the session is: the row it is on, once the list is laid out.
            LaunchedEffect(tree) {
                val at = lines.indexOfFirst { it.row.id == tree.position }
                if (at >= 0) state.scrollToItem(at)
            }
            LazyColumn(Modifier.weight(1f).testTag("tree-rows"), state = state, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(lines, key = { it.row.id }) { line ->
                    TreeLineRow(line, { onOpen(line.row) }, {
                        folded = if (line.row.id in folded) folded - line.row.id else folded + line.row.id
                    })
                }
            }
        }
    }
}

/** One row: indented as in pi's /tree, marked when the session is on it, with its label and what it is. */
@Composable
private fun TreeLineRow(line: TreeLine, onClick: () -> Unit, onFold: () -> Unit) {
    val row = line.row
    Row(
        Modifier.fillMaxWidth().padding(start = (line.depth.coerceAtMost(8) * 16).dp)
            .background(if (row.active) MaterialTheme.colorScheme.surfaceContainerHigh else MaterialTheme.colorScheme.surfaceContainerLow, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            when {
                row.active -> "▸"
                line.branch -> "├"
                else -> "·"
            },
            style = MaterialTheme.typography.bodySmall, color = if (row.active) Pi.Accent else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Column(Modifier.weight(1f)) {
            Text(
                row.text.ifEmpty { "No text" }, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis,
                color = if (row.active) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val under = listOfNotNull(row.label?.let { "label: $it" }, row.role.takeIf { it != "user" }).joinToString(" · ")
            if (under.isNotEmpty()) Text(under, style = MaterialTheme.typography.labelSmall, color = if (row.label != null) Pi.Violet else MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (line.foldable) {
            IconButton(onClick = onFold, Modifier.size(28.dp).testTag("tree-fold:${row.id}")) {
                Text(if (line.folded) "▸" else "▾", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** What one entry says, and what may be done with it: go there (with a summary of the branch left), and label it. */
@Composable
private fun TreeEntryPage(
    view: TreeView, entry: TreeRow, canMove: Boolean, canLabel: Boolean,
    onBack: () -> Unit, onGo: (Boolean, String) -> Unit, onLabel: (String) -> Unit,
) {
    val text = view.text
    val at = view.tree?.position == entry.id
    var instructions by rememberSaveable(entry.id) { mutableStateOf("") }
    var summarize by rememberSaveable(entry.id) { mutableStateOf(false) }
    var label by rememberSaveable(entry.id, entry.label) { mutableStateOf(entry.label.orEmpty()) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back to the tree") }
        Column(Modifier.weight(1f)) {
            Text(entry.role, style = MaterialTheme.typography.labelMedium, color = if (entry.active) Pi.Accent else MaterialTheme.colorScheme.onSurfaceVariant)
            if (entry.label != null) Text("label: ${entry.label}", style = MaterialTheme.typography.labelSmall, color = Pi.Violet)
        }
        Text(if (entry.active) "on the session's branch" else "on another branch", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    view.textError?.let { Notice(it, Pi.Error) }
    when {
        view.textError != null -> {}
        text == null -> Loading("Loading the entry…")
        else -> SelectionContainer {
            Surface(Modifier.fillMaxWidth().heightIn(max = 260.dp).verticalScroll(rememberScrollState()), shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.surfaceContainerLowest) {
                Text(text.text.ifEmpty { "No text" }, Modifier.padding(10.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    text?.let { if (it.clipped) Hint("Part of this entry is longer than the phone shows, so its prompt cannot be put back in the draft.") }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    if (at) Hint("The session is already here.")
    else Hint(
        if (entry.restoresPrompt) "Going here puts the session before this prompt, so sending it again is another branch."
        else "Going here puts the session after this entry, as pi's /tree does.",
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = { onGo(false, "") }, enabled = canMove && !at, modifier = Modifier.weight(1f)) { Text("Go here") }
        OutlinedButton(onClick = { summarize = !summarize }, enabled = canMove && !at, modifier = Modifier.weight(1f)) {
            Text(if (summarize) "Summary on" else "Summarize first")
        }
    }
    if (summarize) {
        OutlinedTextField(
            value = instructions, onValueChange = { instructions = it.take(TREE_INSTRUCTIONS_MAX) }, modifier = Modifier.fillMaxWidth().testTag("tree-instructions"),
            label = { Text("What the summary should keep") }, minLines = 2, maxLines = 4,
            supportingText = { Text("Left empty, pi summarizes the branch in its own way.") },
        )
        Button(onClick = { onGo(true, instructions) }, enabled = canMove && !at, modifier = Modifier.fillMaxWidth()) {
            Text("Go here, summarizing the branch left")
        }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    OutlinedTextField(
        value = label, onValueChange = { label = it.replace("\n", " ").take(TREE_LABEL_MAX) }, modifier = Modifier.fillMaxWidth().testTag("tree-label"),
        label = { Text("Label") }, singleLine = true, supportingText = { Text("An empty label removes the one this entry has.") },
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilledTonalButton(onClick = { onLabel(label) }, enabled = canLabel && label.trim() != entry.label.orEmpty()) { Text("Save label") }
        if (entry.label != null) TextButton(onClick = { onLabel("") }, enabled = canLabel) { Text("Remove label") }
    }
}
