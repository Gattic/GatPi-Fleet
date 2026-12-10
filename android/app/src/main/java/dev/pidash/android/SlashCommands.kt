package dev.pidash.android

/**
 * Commands matching a draft that starts with a slash command name: the built-ins pi-dash can run,
 * then Pi's extension commands, prompt templates and skills. Once the draft has arguments the list
 * is empty, since arguments are typed rather than chosen. Names match fuzzily, as in Pi's own
 * command menu: the typed characters must appear in order but need not be adjacent, and the closest
 * matches come first. Skills also match their bare name.
 */
fun slashSuggestions(commands: List<SlashCommand>, draft: String, limit: Int = 8): List<SlashCommand> {
    val text = draft.trimStart()
    if (!text.startsWith("/")) return emptyList()
    val query = text.substring(1).lowercase()
    if (query.any(Char::isWhitespace)) return emptyList()
    if (query.isEmpty()) return commands.take(limit)
    return commands
        .mapNotNull { command ->
            listOf(command.name, command.name.removePrefix("skill:"))
                .mapNotNull { fuzzyScore(query, it.lowercase()) }
                .minOrNull()
                ?.let { score -> command to score }
        }
        .sortedBy { (_, score) -> score }
        .take(limit)
        .map { (command, _) -> command }
}

/**
 * Pi's fuzzy match score (pi-tui's fuzzyMatch) of a lowercase [query] in a lowercase [text]: null
 * unless every query character appears in order; lower is closer. Adjacent and word-start matches
 * score better, gaps and later positions worse, and the whole text scores best.
 */
private fun fuzzyScore(query: String, text: String): Double? {
    if (query.length > text.length) return null
    // Greedy alignment: each query character at its first occurrence after the previous one.
    val greedy = IntArray(query.length)
    var last = -1
    for (k in query.indices) {
        last = text.indexOf(query[k], last + 1)
        if (last == -1) return null
        greedy[k] = last
    }
    // The greedy alignment can scatter the query over an earlier part of the text, so every
    // contiguous occurrence is scored too and the best alignment kept.
    var score = positionScore(text, greedy)
    var start = text.indexOf(query)
    while (start != -1) {
        score = minOf(score, positionScore(text, IntArray(query.length) { start + it }))
        start = text.indexOf(query, start + 1)
    }
    return if (query == text) score - 100 else score
}

private fun positionScore(text: String, positions: IntArray): Double {
    var score = 0.0
    var last = -1
    var run = 0
    for (i in positions) {
        if (last == i - 1) {
            run++
            score -= run * 5
        } else {
            run = 0
            if (last >= 0) score += (i - last - 1) * 2
        }
        if (i == 0 || text[i - 1].isWhitespace() || text[i - 1] in "-_./:") score -= 10
        score += i * 0.1
        last = i
    }
    return score
}
