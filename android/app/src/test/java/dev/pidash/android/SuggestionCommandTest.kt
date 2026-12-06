package dev.pidash.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class SuggestionCommandTest {
    @Test fun aPlainSuggestionRequestCarriesNoDirection() {
        val command = suggestionCommand("")
        assertEquals("suggest", command.getString("kind"))
        assertFalse(command.has("direction"))
    }

    @Test fun aDirectionIsTrimmedAndCarriedWithTheRequest() {
        val command = suggestionCommand("  focus on the failing tests  ")
        assertEquals("suggest", command.getString("kind"))
        assertEquals("focus on the failing tests", command.getString("direction"))
    }

    @Test fun aBlankDirectionIsOmittedRatherThanRejectedByTheGateway() {
        assertFalse(suggestionCommand("   ").has("direction"))
    }

    @Test fun theSuggestionModelIsSentAsItsProviderAndAnIdThatMayHoldSlashes() {
        val command = suggestionModelCommand("openrouter/openai/gpt-6.1-sol")!!
        assertEquals("suggestionModel", command.getString("kind"))
        assertEquals("openrouter", command.getString("provider"))
        assertEquals("openai/gpt-6.1-sol", command.getString("id"))
    }

    @Test fun aModelWithoutProviderOrIdIsNoCommand() {
        listOf("gpt-6", "/gpt-6", "openai-codex/").forEach { assertNull(it, suggestionModelCommand(it)) }
    }
}
