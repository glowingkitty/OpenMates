# Voice reply latency measurement

On December 2, the dev API made 16 old assistant-speech safety calls on four synthetic assistant clauses. Every clause was approved. The standalone check took a median of 466 ms, with a range of 381–772 ms.

A second probe compared 12 matched speech-stage pairs. Each run opened the same ElevenLabs realtime voice before timing. The old path started the safety check and synthesis together and held the first audio until both had completed. The candidate path released the first audio from synthesis. Order alternated between old-first and candidate-first.

| First audio after text handoff | Median |
| --- | ---: |
| With the speech check | 561 ms |
| Without the speech check | 116 ms |
| Median of the 12 paired savings | **444 ms** |

Pairwise savings ranged from 326 to 573 ms. The probe isolates the speech stage and excludes transcription, response generation, durable claim, credit checks and browser playback. One old-path sample had slower synthesis than its matched run and is retained in the 12 pairs.


## Prompt-injection corpus

The eight cases in the committed app-skill prompt-injection corpus produced the expected unit verdicts on both the running baseline and the candidate. The same dev API process boundary supplied provider credentials. Median scan time was 810 ms on the baseline and 392 ms with typed decisions. Each variant ran once per case. The first call of each variant is included, so these numbers measure the corpus and do not establish warm web-search request latency.
