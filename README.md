# استخبى — hide

لعبة استخبى لاتنين على الموبايل من خلال المتصفح. واحد الحرامي بيستخبى في مكان في البيت، والتاني الظابط بيدور عليه ويفتح الأماكن.

Two-player hide and seek over the internet: share a 4-letter room code, pick roles (thief / officer), or toss a coin. Black and orange, Arabic RTL, phone first.

## التشغيل

افتح الرابط من الموبايل: https://mn3m1992.github.io/hide/

1. واحد يعمل غرفة ويبعت الكود (4 حروف) للتاني.
2. التاني يدخل الكود.
3. كل واحد يختار دوره أو يعملوا قرعة.
4. الحرامي يختار شخصية ومكان، والظابط يدور.

## Notes

- Transport: PeerJS public cloud broker (free, no account). Direct WebRTC with STUN plus a public TURN relay fallback.
- No backend, no accounts, no install. Static files only, hosted on GitHub Pages.
- If a player drops, the other side shows a message and the round state stays on the host, so a rejoin continues from the same place.
