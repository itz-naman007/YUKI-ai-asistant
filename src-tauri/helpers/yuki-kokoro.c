// yuki-kokoro: keeps a Kokoro TTS model loaded (via the sherpa-onnx C API) and synthesises one request
// per stdin line, so Yuki gets natural voices without paying the model-load cost on every sentence.
//
// usage:  yuki-kokoro.exe <model.onnx> <voices.bin> <tokens.txt> <lexicon[,lexicon]> <threads> [espeak-ng-data] [dict]
// stdin:  <speaker_id>\t<speed>\t<output.wav>\t<text>\n      (UTF-8)
// stdout: "READY <sample_rate>" once, then "OK <output.wav>" or "ERR <message>" per request.
//
// build:  cl /nologo /O2 /utf-8 yuki-kokoro.c /I <sherpa>\include /link <sherpa>\lib\sherpa-onnx-c-api.lib
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "sherpa-onnx/c-api/c-api.h"

static char *next_field(char **s) {
  char *start = *s, *tab = strchr(start, '\t');
  if (!tab) return NULL;
  *tab = '\0';
  *s = tab + 1;
  return start;
}

int main(int argc, char **argv) {
  if (argc < 6) {
    fprintf(stderr, "usage: %s model voices tokens lexicon threads\n", argv[0]);
    return 2;
  }
  SherpaOnnxOfflineTtsConfig config;
  memset(&config, 0, sizeof(config));
  config.model.kokoro.model = argv[1];
  config.model.kokoro.voices = argv[2];
  config.model.kokoro.tokens = argv[3];
  config.model.kokoro.lexicon = argv[4];
  // espeak-ng data: pronounces words missing from the lexicon (names, technical terms).
  // Requires sherpa-onnx v1.13.x; v2.x ignores it and silently skips unknown words.
  if (argc > 6) config.model.kokoro.data_dir = argv[6];
  if (argc > 7) config.model.kokoro.dict_dir = argv[7];
  config.model.kokoro.length_scale = 1.0f;
  config.model.num_threads = atoi(argv[5]);
  config.model.provider = "cpu";
  config.max_num_sentences = 1;

  const SherpaOnnxOfflineTts *tts = SherpaOnnxCreateOfflineTts(&config);
  if (!tts) {
    printf("ERR failed to load model\n");
    fflush(stdout);
    return 1;
  }
  // The first synthesis is several times slower (graph/kernel warm-up); pay it before reporting READY.
  const SherpaOnnxGeneratedAudio *warm = SherpaOnnxOfflineTtsGenerate(tts, "Hello there, how are you today?", 0, 1.0f);
  if (warm) SherpaOnnxDestroyOfflineTtsGeneratedAudio(warm);
  printf("READY %d\n", SherpaOnnxOfflineTtsSampleRate(tts));
  fflush(stdout);

  static char line[1 << 16];
  while (fgets(line, sizeof(line), stdin)) {
    size_t len = strlen(line);
    while (len && (line[len - 1] == '\n' || line[len - 1] == '\r')) line[--len] = '\0';
    if (!len) continue;
    char *p = line;
    char *sid = next_field(&p), *speed = next_field(&p), *out = next_field(&p), *text = p;
    if (!sid || !speed || !out || !*text) {
      printf("ERR bad request\n");
      fflush(stdout);
      continue;
    }
    const SherpaOnnxGeneratedAudio *audio = SherpaOnnxOfflineTtsGenerate(tts, text, atoi(sid), (float)atof(speed));
    if (!audio || audio->n <= 0) {
      printf("ERR synthesis failed\n");
    } else if (!SherpaOnnxWriteWave(audio->samples, audio->n, audio->sample_rate, out)) {
      printf("ERR cannot write %s\n", out);
    } else {
      printf("OK %s\n", out);
    }
    if (audio) SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio);
    fflush(stdout);
  }
  SherpaOnnxDestroyOfflineTts(tts);
  return 0;
}
