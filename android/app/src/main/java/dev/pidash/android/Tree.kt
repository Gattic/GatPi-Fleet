package dev.pidash.android

import org.json.JSONObject

/** The longest label an entry keeps, and the longest instructions a summary is asked for with; the host caps both. */
const val TREE_LABEL_MAX = 100
const val TREE_INSTRUCTIONS_MAX = 2000

/** How pi's /tree narrows the entries it lists; [wire] names the filter to the host. */
enum class TreeFilter(val wire: String, val label: String) {
    Default("default", "Default"), NoTools("no-tools", "No tools"), UserOnly("user-only", "Prompts"), LabeledOnly("labeled-only", "Labeled"), All("all", "All"),
}

/**
 * One listed entry of a session's tree. [parent] is the nearest listed entry above it, and [active] says it is on the
 * path to where the session is.
 */
data class TreeRow(val id: String, val parent: String?, val kind: String, val text: String, val label: String?, val active: Boolean) {
    /** Going to it puts the session before it and its text back in the prompt, to send again; going to any other puts the session after it. */
    val restoresPrompt: Boolean get() = kind == "user" || kind == "message"
    /** What the entry is, in words. */
    val role: String get() = if (kind == "summary") "branch summary" else kind
}

/**
 * A session's entries as pi's /tree lists them: each after its parent, the session's own branch first. The filter
 * lists [matched] entries, of which [rows] has the newest.
 */
data class SessionTree(val leafId: String?, val matched: Int, val rows: List<TreeRow>) {
    val limited: Boolean get() = rows.size < matched
    /** The listed entry the session is at: [leafId], or the nearest listed entry above it when it is not listed itself. */
    val position: String? get() = rows.lastOrNull { it.active }?.id

    companion object {
        fun parse(j: JSONObject): SessionTree {
            val seen = HashSet<String>()
            val rows = j.getJSONArray("rows").objects().map {
                val row = TreeRow(it.getString("id"), it.text("parent"), it.getString("kind"), it.getString("text"), it.text("label"), it.getBoolean("active"))
                // The layout relies on it: a row comes after the row it is listed under, and is listed once.
                require((row.parent == null || row.parent in seen) && seen.add(row.id)) { "Invalid session tree" }
                row
            }
            val matched = j.getInt("matched")
            require(matched >= rows.size) { "Invalid session tree entry count" }
            return SessionTree(j.text("leafId"), matched, rows)
        }
    }
}

/** An entry's text as far as the host sends it; [clipped] when the entry says more. */
data class TreeEntry(val text: String, val clipped: Boolean) {
    companion object {
        fun parse(j: JSONObject) = TreeEntry(j.getString("text"), j.getBoolean("clipped"))
    }
}

/**
 * A row as it is drawn: indented by [depth], and marked as a [branch] when it is one of several continuations of the
 * row it hangs under. What follows a [foldable] row can be put away; it is put away under a [folded] one.
 */
data class TreeLine(val row: TreeRow, val depth: Int, val branch: Boolean, val foldable: Boolean, val folded: Boolean)

/**
 * The rows of [rows] to draw: those in which every word of [query] occurs (in the text, the label or what the entry is),
 * without what follows a row in [folded]. A row whose parent is not drawn hangs under the nearest drawn row above it.
 * Rows are indented as in pi's /tree: what simply follows stays at the same depth, and each of several continuations
 * goes one deeper, as does what follows them.
 */
fun treeLines(rows: List<TreeRow>, query: String, folded: Set<String>): List<TreeLine> {
    val words = query.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
    /** The nearest drawn row at or above each row; null when there is none. Rows come after their parents. */
    val drawnAt = HashMap<String, String?>()
    val putAway = HashSet<String>()
    /** The drawn rows with the drawn row each hangs under. */
    val drawn = ArrayList<Pair<TreeRow, String?>>()
    for (row in rows) {
        if (row.parent != null && (row.parent in folded || row.parent in putAway)) { putAway += row.id; continue }
        val above = row.parent?.let(drawnAt::get)
        val haystack = "${row.label.orEmpty()} ${row.role} ${row.text}".lowercase()
        val shown = words.all { it in haystack }
        drawnAt[row.id] = if (shown) row.id else above
        if (shown) drawn += row to above
    }
    val continuations = drawn.groupingBy { it.second }.eachCount()
    val severalRoots = (continuations[null] ?: 0) > 1
    // pi's indentation, before several roots are shifted back to the margin: the indent of each drawn row, and
    // whether it is one of several continuations.
    val indent = HashMap<String, Int>()
    val branched = HashMap<String, Boolean>()
    return drawn.map { (row, above) ->
        val several = (continuations[above] ?: 0) > 1
        val level = when {
            above == null -> if (severalRoots) 1 else 0
            several || (branched.getValue(above) && indent.getValue(above) > 0) -> indent.getValue(above) + 1
            else -> indent.getValue(above)
        }
        indent[row.id] = level
        branched[row.id] = several
        val isFolded = row.id in folded
        TreeLine(
            row, depth = if (severalRoots) maxOf(0, level - 1) else level, branch = above != null && several,
            foldable = isFolded || ((continuations[row.id] ?: 0) > 0 && (above == null || several)), folded = isFolded,
        )
    }
}

/**
 * The tree sheet of session [sessionId]: its [tree] under [filter] once the host sent it, and the [entry] being
 * looked at with its whole [text].
 */
data class TreeView(
    val sessionId: String, val filter: TreeFilter = TreeFilter.Default, val tree: SessionTree? = null, val loading: Boolean = false, val error: String? = null,
    val entry: TreeRow? = null, val text: TreeEntry? = null, val textError: String? = null,
)
