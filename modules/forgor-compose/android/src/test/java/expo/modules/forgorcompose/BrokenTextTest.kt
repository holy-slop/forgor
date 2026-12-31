package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Test

/** The cases of returnKey.test.tsx, for the same rule in lineEdit.ts. */
class BrokenTextTest {
  private fun check(old: String, now: String, vararg lines: String) = assertEquals(lines.toList(), brokenText(old, now)?.lines)

  @Test
  fun `several pasted lines`() {
    check("Alpha", "Alpha one\ntwo", "Alpha one", "two")
    check("Alpha", "Alone\ntwo\nthreepha", "Alone", "two", "threepha")
    check("Alpha", "Aone\ntwoa", "Aone", "twoa")
    check("", "\n  one \n\n \t\n two\n\n", "one", "two")
    check("", "- one\n* two\n\u2022 three\n[ ] four\n5. five", "- one", "* two", "\u2022 three", "[ ] four", "5. five")
    check("", "one\r\ntwo\r\n", "one", "two")
    check("", "one\u2028two\u2029three\u0085four\rfive\u000Bsix\u000Cseven", "one", "two", "three", "four", "five", "six", "seven")
    check("one", "one\none", "one", "one")
    check("\uD83C\uDF89", "\uD83C\uDF89\n\uD83C\uDF88", "\uD83C\uDF89", "\uD83C\uDF88")
  }

  @Test
  fun `a Return, and a word with one`() {
    check("Alpha", "Alpha\n", "Alpha")
    check("Alpha", "Al\npha", "Alpha")
    check("Alpha", "A\na", "Aa")
    check("", "\n")
    check("Alpha", "Alpha word\n", "Alpha word")
    check("Alpha", "Al word\npha", "Al wordpha")
    check("", "one\r\n", "one")
  }

  @Test
  fun `no line break put in`() {
    assertEquals(null, brokenText("", "one"))
    assertEquals(null, brokenText("one\ntwo", "one\ntwox"))
  }
}
