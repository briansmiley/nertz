#!/usr/bin/env bash
# A page for auditioning sounds: the game's own clips (client/sounds) and every sound in four CC0 packs from
# OpenGameArt, each a button that plays it, with speed and volume sliders and a filter. The packs are downloaded once
# into soundboard/ (gitignored, about 6 MB); the page is rewritten on every run, so the game's list follows CREDITS.md.
#
#   scripts/soundboard.sh          build, then open the page
#   scripts/soundboard.sh --no-open
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=soundboard
mkdir -p "$OUT/packs"

# macOS's own curl trusts certificates it shouldn't; use Homebrew's where there is one.
CURL=curl
[ -x /opt/homebrew/opt/curl/bin/curl ] && CURL=/opt/homebrew/opt/curl/bin/curl

for z in kenney_casino-audio kenney_interfaceSounds RPGsounds_Kenney UI_SFX_Set; do
  [ -d "$OUT/packs/$z" ] && continue
  echo "downloading $z"
  "$CURL" -sfL -o "$OUT/packs/$z.zip" "https://opengameart.org/sites/default/files/$z.zip"
  unzip -qo "$OUT/packs/$z.zip" -d "$OUT/packs/$z"
  rm "$OUT/packs/$z.zip"
done

python3 -I - "$OUT" <<'EOF'
import html, os, re, sys
out = sys.argv[1]
os.chdir(out)

# The game's clips, from the table in CREDITS.md: file, the pack recording it was cut from, what it's used for.
used = {}
for line in open('../client/sounds/CREDITS.md'):
    m = re.match(r"\| `([\w-]+\.mp3)` \| [^`|]*`([^`]+)` \| [^|]+\| ([^|]+)\|", line)
    if m: used[m.group(1)] = (m.group(2), m.group(3).strip())
cut_from = {src: f for f, (src, _) in used.items()}

def natural(s): return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', s)]

def sounds(root):
    found = {}
    for dp, _, fs in os.walk(root):
        for f in fs:
            if f.lower().endswith(('.ogg', '.wav', '.mp3')):
                stem = os.path.splitext(f)[0]
                if stem not in found or f.lower().endswith('.ogg'): found[stem] = os.path.join(dp, f)
    return sorted(found.items(), key=lambda kv: natural(kv[0]))

sections = [('In the game now', [(f[:-4], f'../client/sounds/{f}', why) for f, (_, why) in sorted(used.items())])]
for name, root in [('Casino Audio (Kenney): cards, chips, dice', 'packs/kenney_casino-audio'),
                   ('Interface Sounds (Kenney)', 'packs/kenney_interfaceSounds'),
                   ('RPG sounds (Kenney): cloth, paper, wood, metal', 'packs/RPGsounds_Kenney'),
                   ('51 UI sound effects', 'packs/UI_SFX_Set')]:
    rows = []
    for stem, p in sounds(root):
        f = os.path.basename(p)
        rows.append((stem, p, f'we cut {cut_from[f]} from this' if f in cut_from else ''))
    sections.append((name, rows))

body = ''.join(
    f'<h2>{html.escape(name)} <small>{len(rows)}</small></h2>'
    + ''.join(f'<button data-f="{html.escape(p)}"><b>{html.escape(s)}</b><span>{html.escape(n)}</span></button>'
              for s, p, n in rows)
    for name, rows in sections)

open('index.html', 'w').write(f'''<!doctype html><meta charset="utf-8"><title>Nertz sounds</title>
<style>body{{font:15px system-ui;background:#123a41;color:#f1ead8;margin:0;padding:0 32px 60px;max-width:760px}}
.bar{{position:sticky;top:0;background:#123a41;padding:16px 0 10px;z-index:1}} h1{{margin:0 0 8px}}
h2{{color:#e2a019;margin:28px 0 8px;font-size:17px}} h2 small{{opacity:.5;font-weight:400}}
button{{display:flex;gap:16px;align-items:baseline;width:100%;padding:9px 12px;margin:3px 0;border:0;border-radius:7px;background:#0a2228;color:inherit;font:inherit;text-align:left;cursor:pointer}}
button:hover{{background:#0f2f36}} button.playing{{outline:2px solid #e2a019}} button b{{min-width:170px;font-weight:600}} span{{opacity:.65}}
input[type=search]{{width:220px;padding:5px 8px;border-radius:6px;border:0;margin-left:16px}}</style>
<div class=bar><h1>Nertz sounds</h1>
<label>Speed <input type=range id=rate min=0.5 max=2 step=0.05 value=1> <output id=rv>1.00</output></label>
<label>Volume <input type=range id=vol min=0 max=1 step=0.05 value=0.8></label>
<input type=search id=q placeholder="card, cloth, click…"></div>
{body}
<script>
const rate=document.getElementById('rate'),rv=document.getElementById('rv'),vol=document.getElementById('vol'),q=document.getElementById('q');
rate.oninput=()=>rv.value=(+rate.value).toFixed(2);
q.oninput=()=>{{const t=q.value.toLowerCase();for(const b of document.querySelectorAll('button'))b.style.display=b.textContent.toLowerCase().includes(t)?'':'none';}};
for(const b of document.querySelectorAll('button[data-f]'))b.onclick=()=>{{const a=new Audio(b.dataset.f);a.preservesPitch=false;a.playbackRate=+rate.value;a.volume=+vol.value;b.classList.add('playing');a.onended=()=>b.classList.remove('playing');a.play();}};
</script>''')
print(f'{sum(len(r) for _, r in sections)} sounds in {out}/index.html')
EOF

if [ "${1:-}" != "--no-open" ] && command -v open >/dev/null; then open "$OUT/index.html"; fi
