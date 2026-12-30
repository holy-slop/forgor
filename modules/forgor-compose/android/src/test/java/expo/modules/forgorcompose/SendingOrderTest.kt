package expo.modules.forgorcompose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Like Compose's connection: edits wait for the end of the batch, keys and actions don't. */
private class Connection {
  val done = mutableListOf<String>()
  private val waiting = mutableListOf<String>()
  private var depth = 0

  val order = SendingOrder(begin = { depth++; true }, end = { depth--; apply(); depth > 0 })

  private fun apply() {
    if (depth != 0) return
    done += waiting
    waiting.clear()
  }

  fun edit(text: String) {
    waiting += text
    apply()
  }

  fun key(name: String) = order.now { done.add(name) }
}

class SendingOrderTest {
  private val connection = Connection()
  private val order = connection.order

  @Test
  fun `without a batch a key takes effect between the edits around it`() {
    connection.edit("a")
    connection.key("delete")
    connection.edit("b")
    assertEquals(listOf("a", "delete", "b"), connection.done)
  }

  @Test
  fun `a key in a batch comes after the edits sent before it`() {
    order.begin()
    connection.edit("a")
    connection.key("delete")
    connection.edit("b")
    assertEquals(listOf("a", "delete"), connection.done)
    order.end()
    assertEquals(listOf("a", "delete", "b"), connection.done)
  }

  @Test
  fun `a key in nested batches leaves each of them open`() {
    order.begin()
    order.begin()
    connection.edit("a")
    connection.key("go")
    connection.edit("b")
    assertTrue(order.end())
    assertEquals(listOf("a", "go"), connection.done)
    assertFalse(order.end())
    assertEquals(listOf("a", "go", "b"), connection.done)
  }

  @Test
  fun `a batch that has ended is not opened again`() {
    order.begin()
    order.end()
    connection.key("delete")
    connection.edit("a")
    assertEquals(listOf("delete", "a"), connection.done)
  }

  @Test
  fun `it tells whether the key was used`() {
    assertTrue(order.now { true })
    assertFalse(order.now { false })
  }
}
