package dev.pidash.android

import org.json.JSONObject

/** Where a host's folders start being listed: its home directory, which the host itself expands. */
const val HOME_DIRECTORY = "~"

/** A folder of a host. [path] is the host's own and is sent back as it is: to list the folder, or to start pi in it. */
data class Folder(val name: String, val path: String)

/**
 * The folders in [path] on [host] (null: the gateway's machine). [parent] is the directory it is in, null at the top;
 * [truncated]: it has more folders than the host lists.
 */
data class Directory(val host: String?, val path: String, val parent: String?, val folders: List<Folder>, val truncated: Boolean) {
    /** The directory as pi-dash shows it: `host:/path` on a remote host. */
    val location: String get() = host?.let { "$it:$path" } ?: path
    /** The directory's own name, which a session started in it is called by. */
    val label: String get() = path.trimEnd('/').substringAfterLast('/').ifEmpty { path }

    companion object {
        fun parse(j: JSONObject) = Directory(
            j.text("host"), j.getString("path"), j.text("parent"),
            j.getJSONArray("directories").objects().map { Folder(it.getString("name"), it.getString("path")) }, j.getBoolean("truncated"),
        )
    }
}

/**
 * The New project page: the folder of [host] being looked at, to start pi in it or in a new folder made there.
 * [directory] stays while another is asked for ([loading]); [error] says why that one could not be listed.
 */
data class NewProjectView(val host: String? = null, val directory: Directory? = null, val loading: Boolean = true, val error: String? = null)
