package au.mausdroid

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class GgufMetadataTest {
    private fun fixture(offset: Long = 0, splitCount: Int? = null): ByteArray {
        val buffer = ByteBuffer.allocate(1024).order(ByteOrder.LITTLE_ENDIAN)
        fun string(s: String) {
            val bytes = s.toByteArray()
            buffer.putLong(bytes.size.toLong()).put(bytes)
        }
        buffer.put("GGUF".toByteArray()).putInt(3).putLong(1).putLong(if (splitCount == null) 3 else 4)
        string("general.architecture")
        buffer.putInt(8)
        string("synthetic")
        string("general.name")
        buffer.putInt(8)
        string("Sample")
        string("general.file_type")
        buffer.putInt(4).putInt(15)
        if (splitCount != null) {
            string("split.count")
            buffer.putInt(2).putShort(splitCount.toShort())
        }
        string("tensor")
        buffer.putInt(1).putLong(32).putInt(0).putLong(offset)
        buffer.position((buffer.position() + 31) / 32 * 32)
        repeat(32) { buffer.putFloat(1f) }
        return buffer.array().copyOf(buffer.position())
    }

    private fun parse(bytes: ByteArray): Map<String, Any> {
        val file = File.createTempFile("dandroid-test", ".gguf")
        try {
            file.writeBytes(bytes)
            return file.inputStream().use { readGguf(it.channel) }
        } finally {
            file.delete()
        }
    }

    @Test fun readsArchitectureAndQuantisation() {
        val data = parse(fixture())
        assertEquals(3L, data["version"])
        assertEquals("synthetic", data["general.architecture"])
        assertEquals(15L, data["general.file_type"])
    }

    @Test fun refusesTruncatedAndSplitModels() {
        assertThrows(IllegalArgumentException::class.java) { parse(fixture().copyOf(28)) }
        assertThrows(IllegalArgumentException::class.java) { parse(fixture(offset = 4096)) }
        assertThrows(IllegalArgumentException::class.java) { parse(fixture(splitCount = 2)) }
    }
}
