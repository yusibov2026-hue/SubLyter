#define _GNU_SOURCE
#include <jni.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tinyasr.h"
#include "tinylid.h"

static atomic_int g_cancel_flag = 0;

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} sbuf;

static int sbuf_init(sbuf *b, size_t initial_cap) {
    size_t cap = initial_cap < 256 ? 256 : initial_cap;
    b->data = (char *)malloc(cap);
    if (!b->data) {
        b->len = 0;
        b->cap = 0;
        return 0;
    }
    b->data[0] = '\0';
    b->len = 0;
    b->cap = cap;
    return 1;
}

static void sbuf_free(sbuf *b) {
    free(b->data);
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

static int sbuf_reserve(sbuf *b, size_t add) {
    if (add > SIZE_MAX - b->len - 1) return 0;
    size_t need = b->len + add + 1;
    if (need <= b->cap) return 1;
    size_t new_cap = b->cap ? b->cap : 256;
    while (new_cap < need) {
        if (new_cap > SIZE_MAX / 2) {
            new_cap = need;
            break;
        }
        new_cap *= 2;
    }
    char *p = (char *)realloc(b->data, new_cap);
    if (!p) return 0;
    b->data = p;
    b->cap = new_cap;
    return 1;
}

static int sbuf_append_n(sbuf *b, const char *s, size_t n) {
    if (!sbuf_reserve(b, n)) return 0;
    if (n > 0) memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
    return 1;
}

static int sbuf_append_c(sbuf *b, char c) {
    return sbuf_append_n(b, &c, 1);
}

static int sbuf_append_json_array_items(sbuf *b, const char *json_arr, int *has_items) {
    if (!json_arr) return 1;
    const char *start = json_arr;
    while (*start == ' ' || *start == '\t' || *start == '\r' || *start == '\n') start++;
    if (*start == '[') start++;
    while (*start == ' ' || *start == '\t' || *start == '\r' || *start == '\n') start++;

    size_t slen = strlen(start);
    while (slen > 0) {
        char c = start[slen - 1];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') slen--;
        else break;
    }
    if (slen > 0 && start[slen - 1] == ']') slen--;
    while (slen > 0) {
        char c = start[slen - 1];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') slen--;
        else break;
    }
    if (slen == 0) return 1;
    if (*has_items) {
        if (!sbuf_append_c(b, ',')) return 0;
    }
    if (!sbuf_append_n(b, start, slen)) return 0;
    *has_items = 1;
    return 1;
}

static void throw_runtime(JNIEnv *env, const char *msg) {
    jclass ex = (*env)->FindClass(env, "java/lang/RuntimeException");
    if (ex) {
        (*env)->ThrowNew(env, ex, msg && msg[0] ? msg : "TinyASR native error");
    }
}

static uint8_t *read_file_all(const char *path, size_t *out_len) {
    *out_len = 0;
    if (!path || !path[0]) return NULL;
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    if (fseek(f, 0, SEEK_END) != 0) {
        fclose(f);
        return NULL;
    }
    long sz = ftell(f);
    if (sz <= 0) {
        fclose(f);
        return NULL;
    }
    if (fseek(f, 0, SEEK_SET) != 0) {
        fclose(f);
        return NULL;
    }
    size_t n = (size_t)sz;
    uint8_t *buf = (uint8_t *)malloc(n);
    if (!buf) {
        fclose(f);
        return NULL;
    }
    size_t got = fread(buf, 1, n, f);
    fclose(f);
    if (got != n) {
        free(buf);
        return NULL;
    }
    *out_len = n;
    return buf;
}

static int pin_to_big_cores(void) {
    int cap[CPU_SETSIZE];
    int n = 0;
    int max = 0;
    int big = 0;
    for (; n < CPU_SETSIZE; n++) {
        char path[64];
        snprintf(path, sizeof(path), "/sys/devices/system/cpu/cpu%d/cpu_capacity", n);
        FILE *f = fopen(path, "r");
        if (!f) break;
        if (fscanf(f, "%d", &cap[n]) != 1) cap[n] = 0;
        fclose(f);
        if (cap[n] > max) max = cap[n];
    }
    cpu_set_t set;
    CPU_ZERO(&set);
    for (int i = 0; i < n; i++) {
        if (max > 0 && cap[i] * 10 >= max * 9) {
            CPU_SET(i, &set);
            big++;
        }
    }
    if (big > 0) {
        (void)sched_setaffinity(0, sizeof(set), &set);
    }
    return big;
}

JNIEXPORT jint JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeVersion(JNIEnv *env, jclass cls) {
    (void)env;
    (void)cls;
    return (jint)tinyasr_version();
}

JNIEXPORT jint JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativePinToBigCores(JNIEnv *env, jclass cls) {
    (void)env;
    (void)cls;
    return (jint)pin_to_big_cores();
}

JNIEXPORT jlong JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeLoadModel(
    JNIEnv *env,
    jclass cls,
    jstring asrPathJ,
    jstring vadPathJ,
    jstring paraPathJ,
    jint threads
) {
    (void)cls;
    if (!asrPathJ || !vadPathJ) {
        throw_runtime(env, "Missing ASR or VAD model path");
        return 0;
    }
    const char *asr_path = (*env)->GetStringUTFChars(env, asrPathJ, NULL);
    const char *vad_path = (*env)->GetStringUTFChars(env, vadPathJ, NULL);
    const char *para_path = paraPathJ ? (*env)->GetStringUTFChars(env, paraPathJ, NULL) : NULL;
    if (!asr_path || !vad_path) {
        if (asr_path) (*env)->ReleaseStringUTFChars(env, asrPathJ, asr_path);
        if (vad_path) (*env)->ReleaseStringUTFChars(env, vadPathJ, vad_path);
        if (para_path) (*env)->ReleaseStringUTFChars(env, paraPathJ, para_path);
        throw_runtime(env, "Out of memory reading model paths");
        return 0;
    }

    char err[512];
    err[0] = '\0';
    tinyasr_models *m = tinyasr_load_file(asr_path, vad_path, err, sizeof(err));
    if (m && para_path && para_path[0]) {
        char perr[256];
        perr[0] = '\0';
        (void)tinyasr_set_para_file(m, para_path, perr, sizeof(perr));
    }
    (*env)->ReleaseStringUTFChars(env, asrPathJ, asr_path);
    (*env)->ReleaseStringUTFChars(env, vadPathJ, vad_path);
    if (para_path) (*env)->ReleaseStringUTFChars(env, paraPathJ, para_path);

    if (!m) {
        throw_runtime(env, err[0] ? err : "tinyasr_load_file failed");
        return 0;
    }
    uint32_t t = threads > 0 ? (uint32_t)threads : 1u;
    tinyasr_set_threads(m, t);
    return (jlong)(uintptr_t)m;
}

JNIEXPORT void JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeFreeModel(JNIEnv *env, jclass cls, jlong handle) {
    (void)env;
    (void)cls;
    if (handle == 0) return;
    tinyasr_free((tinyasr_models *)(uintptr_t)handle);
}

JNIEXPORT jlong JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeLoadLid(
    JNIEnv *env,
    jclass cls,
    jstring lidPathJ,
    jstring vadPathJ,
    jint threads
) {
    (void)cls;
    if (!lidPathJ) return 0;
    const char *lid_path = (*env)->GetStringUTFChars(env, lidPathJ, NULL);
    const char *vad_path = vadPathJ ? (*env)->GetStringUTFChars(env, vadPathJ, NULL) : NULL;
    if (!lid_path) {
        if (vad_path) (*env)->ReleaseStringUTFChars(env, vadPathJ, vad_path);
        return 0;
    }

    size_t lid_len = 0;
    uint8_t *lid_bytes = read_file_all(lid_path, &lid_len);
    TinylidModel *lid = NULL;
    if (lid_bytes && lid_len > 0) {
        lid = tinylid_load(lid_bytes, lid_len);
    }
    free(lid_bytes);

    if (lid && vad_path && vad_path[0]) {
        size_t vad_len = 0;
        uint8_t *vad_bytes = read_file_all(vad_path, &vad_len);
        if (vad_bytes && vad_len > 0) {
            (void)tinylid_set_vad(lid, vad_bytes, vad_len);
        }
        free(vad_bytes);
    }

    (*env)->ReleaseStringUTFChars(env, lidPathJ, lid_path);
    if (vad_path) (*env)->ReleaseStringUTFChars(env, vadPathJ, vad_path);

    if (lid) {
        uint32_t t = threads > 0 ? (uint32_t)threads : 1u;
        tinylid_set_threads(lid, t);
    }
    return (jlong)(uintptr_t)lid;
}

JNIEXPORT void JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeFreeLid(JNIEnv *env, jclass cls, jlong handle) {
    (void)env;
    (void)cls;
    if (handle == 0) return;
    tinylid_free((TinylidModel *)(uintptr_t)handle);
}

JNIEXPORT jstring JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeDetectLanguage(
    JNIEnv *env,
    jclass cls,
    jlong lidHandle,
    jfloatArray pcmArray,
    jstring candidatesCsvJ
) {
    (void)cls;
    if (lidHandle == 0 || !pcmArray) return NULL;
    TinylidModel *lid = (TinylidModel *)(uintptr_t)lidHandle;
    jsize n = (*env)->GetArrayLength(env, pcmArray);
    if (n <= 0) return NULL;

    jfloat *pcm = (*env)->GetFloatArrayElements(env, pcmArray, NULL);
    if (!pcm) return NULL;

    const char *cand = candidatesCsvJ ? (*env)->GetStringUTFChars(env, candidatesCsvJ, NULL) : NULL;
    char lang[64];
    lang[0] = '\0';
    float prob = 0.0f;
    int32_t rc = tinylid_detect(lid, pcm, (size_t)n, (cand && cand[0]) ? cand : NULL, lang, sizeof(lang), &prob);

    if (cand) (*env)->ReleaseStringUTFChars(env, candidatesCsvJ, cand);
    (*env)->ReleaseFloatArrayElements(env, pcmArray, pcm, JNI_ABORT);

    if (rc != 1 || !lang[0]) return NULL;

    char safe_lang[128];
    size_t j = 0;
    for (size_t i = 0; lang[i] != '\0' && j + 2 < sizeof(safe_lang); i++) {
        char c = lang[i];
        if (c == '"' || c == '\\') {
            safe_lang[j++] = '\\';
            safe_lang[j++] = c;
        } else if ((unsigned char)c >= 0x20) {
            safe_lang[j++] = c;
        }
    }
    safe_lang[j] = '\0';

    char out[192];
    snprintf(out, sizeof(out), "{\"lang\":\"%s\",\"prob\":%.6f}", safe_lang, (double)prob);
    return (*env)->NewStringUTF(env, out);
}

JNIEXPORT void JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeRequestCancel(JNIEnv *env, jclass cls) {
    (void)env;
    (void)cls;
    atomic_store_explicit(&g_cancel_flag, 1, memory_order_relaxed);
}

JNIEXPORT jstring JNICALL
Java_com_fromsub_app_NativeTinyAsr_nativeTranscribeFile(
    JNIEnv *env,
    jclass cls,
    jlong handle,
    jfloatArray pcmArray,
    jstring langJ,
    jstring glossaryJ,
    jint beam
) {
    (void)cls;
    if (handle == 0 || !pcmArray || !langJ) {
        throw_runtime(env, "Invalid arguments to nativeTranscribeFile");
        return NULL;
    }
    atomic_store_explicit(&g_cancel_flag, 0, memory_order_relaxed);

    tinyasr_models *m = (tinyasr_models *)(uintptr_t)handle;
    const char *lang = (*env)->GetStringUTFChars(env, langJ, NULL);
    const char *glossary = glossaryJ ? (*env)->GetStringUTFChars(env, glossaryJ, NULL) : NULL;
    if (!lang) {
        if (glossary) (*env)->ReleaseStringUTFChars(env, glossaryJ, glossary);
        throw_runtime(env, "Out of memory reading language code");
        return NULL;
    }

    char err[512];
    err[0] = '\0';
    uint32_t beam_u = beam >= 0 ? (uint32_t)beam : 1u;
    tinyasr_file *f = tinyasr_file_new(m, lang, beam_u, err, sizeof(err));
    (*env)->ReleaseStringUTFChars(env, langJ, lang);
    if (!f) {
        if (glossary) (*env)->ReleaseStringUTFChars(env, glossaryJ, glossary);
        throw_runtime(env, err[0] ? err : "tinyasr_file_new failed");
        return NULL;
    }

    if (glossary && glossary[0]) {
        tinyasr_file_set_context(f, NULL, glossary, NULL, 1.5f);
    }
    if (glossary) (*env)->ReleaseStringUTFChars(env, glossaryJ, glossary);

    jsize total = (*env)->GetArrayLength(env, pcmArray);
    jfloat *pcm = total > 0 ? (*env)->GetFloatArrayElements(env, pcmArray, NULL) : NULL;
    if (total > 0 && !pcm) {
        tinyasr_file_free(f);
        throw_runtime(env, "Out of memory locking PCM array");
        return NULL;
    }

    sbuf out;
    if (!sbuf_init(&out, 1024) || !sbuf_append_c(&out, '[')) {
        if (pcm) (*env)->ReleaseFloatArrayElements(env, pcmArray, pcm, JNI_ABORT);
        tinyasr_file_free(f);
        sbuf_free(&out);
        throw_runtime(env, "Out of memory allocating transcript buffer");
        return NULL;
    }

    int has_items = 0;
    int cancelled = 0;
    int oom = 0;
    const jsize chunk_size = 80000; /* 5 s at 16 kHz */

    for (jsize off = 0; off < total; off += chunk_size) {
        if (atomic_load_explicit(&g_cancel_flag, memory_order_relaxed)) {
            cancelled = 1;
            break;
        }
        jsize len = total - off;
        if (len > chunk_size) len = chunk_size;
        tinyasr_file_push(f, pcm + off, (size_t)len);
        const char *r;
        while ((r = tinyasr_file_next(f)) != NULL) {
            if (!sbuf_append_json_array_items(&out, r, &has_items)) {
                oom = 1;
                break;
            }
            if (atomic_load_explicit(&g_cancel_flag, memory_order_relaxed)) {
                cancelled = 1;
                break;
            }
        }
        if (cancelled || oom) break;
    }

    if (!cancelled && !oom) {
        tinyasr_file_finish(f);
        const char *r;
        while ((r = tinyasr_file_next(f)) != NULL) {
            if (!sbuf_append_json_array_items(&out, r, &has_items)) {
                oom = 1;
                break;
            }
            if (atomic_load_explicit(&g_cancel_flag, memory_order_relaxed)) {
                cancelled = 1;
                break;
            }
        }
    }

    if (pcm) (*env)->ReleaseFloatArrayElements(env, pcmArray, pcm, JNI_ABORT);
    tinyasr_file_free(f);

    if (cancelled) {
        sbuf_free(&out);
        return NULL;
    }
    if (oom || !sbuf_append_c(&out, ']')) {
        sbuf_free(&out);
        throw_runtime(env, "Out of memory building transcript JSON");
        return NULL;
    }

    jstring res = (*env)->NewStringUTF(env, out.data);
    sbuf_free(&out);
    return res;
}
