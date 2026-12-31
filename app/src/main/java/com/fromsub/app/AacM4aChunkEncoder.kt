package com.fromsub.app

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.File

internal class AacM4aChunkEncoder private constructor(
    private val outFile: File,
    val sampleRate: Int,
    val bitRate: Int,
    private val codec: MediaCodec
) {
    private val bufferInfo = MediaCodec.BufferInfo()
    private val pcmBuf = ByteArray(4096)
    private var pcmUsed = 0

    private var muxer: MediaMuxer? = null
    private var trackIndex = -1
    private var muxerStarted = false
    private var lastMuxPtsUs = 0L
    private var closed = false

    var totalInputSamples: Long = 0L
        private set

    var encodedBytes: Long = 0L
        private set

    fun pushSample(sample: Short) {
        if (closed) return
        val s = sample.toInt()
        pcmBuf[pcmUsed++] = (s and 0xFF).toByte()
        pcmBuf[pcmUsed++] = ((s ushr 8) and 0xFF).toByte()
        if (pcmUsed >= pcmBuf.size) {
            flushPcmBuffer()
        }
    }

    fun feedPcmBytes(src: ByteArray, offset: Int, length: Int) {
        if (closed || length <= 0) return
        var pos = offset
        var remaining = length
        while (remaining > 0 && !closed) {
            val space = pcmBuf.size - pcmUsed
            val copyLen = if (remaining < space) remaining else space
            System.arraycopy(src, pos, pcmBuf, pcmUsed, copyLen)
            pcmUsed += copyLen
            pos += copyLen
            remaining -= copyLen
            if (pcmUsed >= pcmBuf.size) {
                flushPcmBuffer()
            }
        }
    }

    private fun flushPcmBuffer() {
        if (pcmUsed <= 0 || closed) return
        var pos = 0
        while (pos < pcmUsed && !closed) {
            drainOutput(waitUs = 0L)
            val inIndex = codec.dequeueInputBuffer(10_000L)
            if (inIndex >= 0) {
                val inBuf = codec.getInputBuffer(inIndex)
                if (inBuf != null) {
                    inBuf.clear()
                    val writable = minOf(pcmUsed - pos, inBuf.remaining())
                    val aligned = writable and 1.inv()
                    if (aligned > 0) {
                        inBuf.put(pcmBuf, pos, aligned)
                        val ptsUs = (totalInputSamples * 1_000_000L) / sampleRate.toLong()
                        codec.queueInputBuffer(inIndex, 0, aligned, ptsUs, 0)
                        totalInputSamples += (aligned / 2).toLong()
                        pos += aligned
                    } else {
                        codec.queueInputBuffer(inIndex, 0, 0, 0L, 0)
                        break
                    }
                }
            }
            drainOutput(waitUs = 0L)
        }
        pcmUsed = 0
    }

    private fun drainOutput(waitUs: Long): Boolean {
        var sawEos = false
        var outIndex = codec.dequeueOutputBuffer(bufferInfo, waitUs)
        while (outIndex >= 0 || outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
            if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                if (!muxerStarted) {
                    val outFormat = codec.outputFormat
                    val m = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                    muxer = m
                    trackIndex = m.addTrack(outFormat)
                    m.start()
                    muxerStarted = true
                }
            } else if (outIndex >= 0) {
                val outBuf = codec.getOutputBuffer(outIndex)
                val isConfig = (bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                if (isConfig) {
                    bufferInfo.size = 0
                }
                if (outBuf != null && bufferInfo.size > 0 && muxerStarted && trackIndex >= 0) {
                    outBuf.position(bufferInfo.offset)
                    outBuf.limit(bufferInfo.offset + bufferInfo.size)
                    if (bufferInfo.presentationTimeUs < lastMuxPtsUs) {
                        bufferInfo.presentationTimeUs = lastMuxPtsUs
                    } else {
                        lastMuxPtsUs = bufferInfo.presentationTimeUs
                    }
                    muxer?.writeSampleData(trackIndex, outBuf, bufferInfo)
                    encodedBytes += bufferInfo.size.toLong()
                }
                val isEos = (bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
                codec.releaseOutputBuffer(outIndex, false)
                if (isEos) {
                    sawEos = true
                    break
                }
            }
            outIndex = codec.dequeueOutputBuffer(bufferInfo, 0L)
        }
        return sawEos
    }

    fun finish(): Long {
        if (closed) return if (outFile.exists()) outFile.length() else 0L
        try {
            flushPcmBuffer()
            var eosQueued = false
            val endPtsUs = (totalInputSamples * 1_000_000L) / sampleRate.toLong()
            for (attempt in 0 until 20) {
                drainOutput(waitUs = 0L)
                val inIndex = codec.dequeueInputBuffer(10_000L)
                if (inIndex >= 0) {
                    codec.queueInputBuffer(inIndex, 0, 0, endPtsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    eosQueued = true
                    break
                }
            }
            if (eosQueued) {
                for (iter in 0 until 200) {
                    if (drainOutput(waitUs = 10_000L)) break
                }
            } else {
                drainOutput(waitUs = 10_000L)
            }
        } catch (_: Throwable) {
        } finally {
            releaseInternal()
        }
        if (!muxerStarted || !outFile.exists() || outFile.length() <= 0L) {
            try { outFile.delete() } catch (_: Exception) {}
            return 0L
        }
        return outFile.length()
    }

    fun abort() {
        if (closed) {
            try { outFile.delete() } catch (_: Exception) {}
            return
        }
        releaseInternal()
        try { outFile.delete() } catch (_: Exception) {}
    }

    private fun releaseInternal() {
        if (closed) return
        closed = true
        try { codec.stop() } catch (_: Throwable) {}
        try { codec.release() } catch (_: Throwable) {}
        try {
            if (muxerStarted) {
                muxer?.stop()
            }
        } catch (_: Throwable) {}
        try { muxer?.release() } catch (_: Throwable) {}
        muxer = null
    }

    companion object {
        fun open(
            outFile: File,
            preferredSampleRate: Int = 16000,
            bitRate: Int = 32000
        ): AacM4aChunkEncoder {
            val sampleRateCandidates = if (preferredSampleRate == 22050) {
                listOf(22050)
            } else {
                listOf(preferredSampleRate, 22050)
            }
            val bitRateCandidates = listOf(bitRate, 24000, 32000)
                .filter { it >= bitRate }
                .distinct()
            var lastError: Throwable? = null
            for (br in bitRateCandidates) {
                for (sr in sampleRateCandidates) {
                    var codec: MediaCodec? = null
                    try {
                        outFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
                        if (outFile.exists()) outFile.delete()
                        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, sr, 1).apply {
                            setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                            setInteger(MediaFormat.KEY_BIT_RATE, br)
                            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
                        }
                        codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
                        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                        codec.start()
                        return AacM4aChunkEncoder(outFile, sr, br, codec)
                    } catch (t: Throwable) {
                        lastError = t
                        try { codec?.stop() } catch (_: Throwable) {}
                        try { codec?.release() } catch (_: Throwable) {}
                        try { outFile.delete() } catch (_: Exception) {}
                    }
                }
            }
            throw IllegalStateException("Failed to initialize AAC encoder: ${lastError?.message ?: "unknown"}", lastError)
        }
    }
}
