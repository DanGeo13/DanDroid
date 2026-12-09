package au.mausdroid

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel

/** Reads only the GGUF directory. The native loader checks tensor types and loads the weights. */
internal fun readGguf(channel: FileChannel): Map<String, Any> {
    val size = channel.size()
    val scalar = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
    fun read(n: Int): ByteBuffer {
        scalar.clear().limit(n)
        while (scalar.hasRemaining()) require(channel.read(scalar) > 0) { "Incomplete GGUF header." }
        scalar.flip()
        return scalar
    }
    fun u16() = read(2).short.toInt() and 0xffff
    fun u32() = read(4).int.toLong() and 0xffff_ffffL
    fun u64() = read(8).long.also { require(it >= 0) { "Invalid GGUF length." } }
    fun skip(n: Long) {
        require(n >= 0 && n <= size - channel.position()) { "Incomplete GGUF directory." }
        channel.position(channel.position() + n)
    }
    fun str(keep: Boolean): String {
        val n = u64()
        if (!keep) { skip(n); return "" }
        require(n <= 65_536) { "GGUF metadata field is too long." }
        val b = ByteBuffer.allocate(n.toInt())
        while (b.hasRemaining()) require(channel.read(b) > 0) { "Incomplete GGUF string." }
        return String(b.array(), Charsets.UTF_8)
    }
    fun width(type: Int) = when (type) {
        0, 1, 7 -> 1L
        2, 3 -> 2L
        4, 5, 6 -> 4L
        10, 11, 12 -> 8L
        else -> error("Unknown GGUF metadata type.")
    }

    require(u32() == 0x46554747L) { "File is not GGUF." }
    val version = u32()
    require(version in 2..3) { "Unsupported GGUF version $version." }
    val tensors = u64()
    val entries = u64()
    require(tensors in 1..100_000 && entries in 0..100_000) { "Invalid GGUF directory counts." }
    val fields = mutableMapOf<String, Any>("version" to version)
    var alignment = 32L
    repeat(entries.toInt()) {
        val key = str(true)
        val type = u32().toInt()
        when {
            type == 9 -> {
                val item = u32().toInt()
                val count = u64()
                require(count <= 2_000_000) { "GGUF metadata array is too long." }
                if (item == 8) repeat(count.toInt()) { str(false) } else skip(count * width(item))
            }
            type == 8 -> {
                val keep = key in setOf("general.architecture", "general.name", "general.basename", "general.size_label")
                val value = str(keep)
                if (keep) fields[key] = value
            }
            type == 2 && key == "split.count" -> fields[key] = u16()
            type == 4 && key == "general.alignment" -> alignment = u32()
            type == 4 && (key == "general.file_type" || key.endsWith(".context_length")) -> fields[key] = u32()
            else -> skip(width(type))
        }
    }
    require(alignment in 1..4096 && (alignment and (alignment - 1)) == 0L) { "Invalid GGUF alignment." }
    var lastOffset = 0L
    repeat(tensors.toInt()) {
        str(false)
        val dimensions = u32()
        require(dimensions in 1..4) { "Invalid GGUF tensor dimensions." }
        repeat(dimensions.toInt()) { require(u64() > 0) { "Invalid GGUF tensor shape." } }
        u32()
        val offset = u64()
        require(offset % alignment == 0L) { "Invalid GGUF tensor offset." }
        lastOffset = maxOf(offset, lastOffset)
    }
    val dataStart = (channel.position() + alignment - 1) / alignment * alignment
    require(lastOffset < size - dataStart) { "GGUF tensor data is incomplete." }
    require((fields["split.count"] as? Int ?: 1) <= 1) { "This file is one part of a split GGUF. Specialists need a single model file." }
    require(fields["general.architecture"] is String) { "GGUF architecture is missing." }
    return fields
}
