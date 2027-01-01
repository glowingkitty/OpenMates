#!/usr/bin/env bash
# Makes the synthetic speech of the testable quality questions the same way as the ten spoken questions:
# ElevenLabs premade voices through the API container (keys stay in Vault), 16 kHz mono FLAC.
# English: "Rachel" (the existing test speaker). German: premade "Adam" (multilingual model). Never a real person.
# Usage: scripts/generate_quality_questions.sh [question id ...]   (default: all testable)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/scripts/fixtures/quality-questions"
SET="$OUT/questions.json"
EN_VOICE=21m00Tcm4TlvDq8ikWAM
DE_VOICE=pNInz6obpgDQGcFmaJgB
mkdir -p "$OUT"
ids=("$@")
if [ ${#ids[@]} -eq 0 ]; then mapfile -t ids < <(jq -r '.questions[]|select(.testable=="yes")|.id' "$SET"); fi
for id in "${ids[@]}"; do
  lang=$(jq -r --arg i "$id" '.questions[]|select(.id==$i)|.language' "$SET")
  text=$(jq -r --arg i "$id" '.questions[]|select(.id==$i)|.turns[0]' "$SET")
  voice=$EN_VOICE; [ "$lang" = de ] && voice=$DE_VOICE
  docker exec -i api python - --text "$text" --voice-id "$voice" --lead-seconds 0.4 --tail-seconds 0.4 \
    < "$ROOT/backend/scripts/generate_voice_call_speaker_audio.py" | tail -n1 \
    | jq -r .wav_base64 | base64 -d | ffmpeg -nostdin -loglevel error -y -i - -ar 16000 -ac 1 "$OUT/$id.flac"
  echo "$id ok"
done
