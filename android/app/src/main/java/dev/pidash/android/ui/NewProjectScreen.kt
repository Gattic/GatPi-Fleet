package dev.pidash.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.pidash.android.DashViewModel
import dev.pidash.android.Folder
import dev.pidash.android.HOME_DIRECTORY
import dev.pidash.android.NewProjectView
import dev.pidash.android.R

/** Where a new project starts: a folder of a host that pi has not run in yet, or a new folder made in one. */
@Composable
internal fun NewProjectScreen(vm: DashViewModel, fresh: Boolean, enabled: Boolean) {
    val view by vm.newProject.collectAsStateWithLifecycle()
    val choices by vm.projects.collectAsStateWithLifecycle()
    NewProjectContent(
        view ?: return, hosts = choices?.hosts.orEmpty(), gateway = vm.repository.host()?.removePrefix("https://") ?: "Gateway host",
        fresh = fresh, canStart = enabled, onBrowse = vm::browse, onOpen = { vm.confirmNewProject() }, onCreate = { vm.confirmNewProject(it) },
    )
}

/**
 * [hosts] are the gateway's remote hosts, offered beside its own machine ([gateway]). [onBrowse] gets a host and the
 * path of one of its folders to list; [onOpen] starts pi in the folder shown and [onCreate] in a new folder of the
 * name given. [fresh]: the host can be asked now; [canStart]: a session can be started now.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NewProjectContent(
    view: NewProjectView, hosts: List<String>, gateway: String, fresh: Boolean, canStart: Boolean,
    onBrowse: (String?, String) -> Unit, onOpen: () -> Unit, onCreate: (String) -> Unit,
) {
    val directory = view.directory
    // A name typed for a new folder belongs to the folder it was typed in.
    var name by rememberSaveable(directory?.location) { mutableStateOf("") }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Text("Open pi in a folder it has not run in yet, or in a new folder.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        if (hosts.isNotEmpty()) item {
            SectionCard("Host") {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    (listOf<String?>(null) + hosts).forEach { host ->
                        FilterChip(selected = view.host == host, onClick = { onBrowse(host, HOME_DIRECTORY) }, enabled = fresh, label = { Text(host ?: gateway, maxLines = 1) })
                    }
                }
            }
        }
        view.error?.let { item { Notice(it, Pi.Error) } }
        if (directory != null) {
            item {
                SectionCard("Folder") {
                    Text(directory.path, style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(onClick = onOpen, enabled = canStart) { Text("Open pi here") }
                        OutlinedButton(onClick = { directory.parent?.let { onBrowse(directory.host, it) } }, enabled = fresh && directory.parent != null) {
                            Icon(Icons.Filled.KeyboardArrowUp, null, Modifier.size(ButtonDefaults.IconSize)); Spacer(Modifier.width(ButtonDefaults.IconSpacing)); Text("Up")
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    OutlinedTextField(value = name, onValueChange = { name = it }, modifier = Modifier.fillMaxWidth(), label = { Text("New folder name") }, singleLine = true)
                    FilledTonalButton(onClick = { onCreate(name) }, enabled = canStart && name.isNotBlank()) {
                        Icon(Icons.Filled.Add, null, Modifier.size(ButtonDefaults.IconSize)); Spacer(Modifier.width(ButtonDefaults.IconSpacing)); Text("Create and open")
                    }
                }
            }
            item { SectionLabel("Folders") }
        }
        if (view.loading) item { Loading("Loading folders…") }
        if (directory != null) {
            if (directory.folders.isEmpty()) item { Hint("No folders here.") }
            items(directory.folders, key = { it.path }) { folder -> FolderRow(folder, fresh) { onBrowse(directory.host, folder.path) } }
            if (directory.truncated) item { Hint("Only the first ${directory.folders.size} folders are listed.") }
        }
    }
}

@Composable
private fun FolderRow(folder: Folder, enabled: Boolean, onOpen: () -> Unit) {
    Surface(onClick = onOpen, modifier = Modifier.fillMaxWidth(), enabled = enabled, shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.surfaceContainer) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(ImageVector.vectorResource(R.drawable.ic_folder), null, Modifier.size(20.dp), tint = Pi.Dim)
            Text(folder.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
