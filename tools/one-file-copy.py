"""Build the one-file copy of the temple page for "the trivarpu temple" folder (it goes on Netlify).

Every picture the page needs is packed into index.html itself, so the page works even when only
index.html is uploaded. The files stay beside it too: with the whole folder uploaded, the home-screen
details (manifest, big icons) and the WhatsApp preview picture also work.

usage: python tools/one-file-copy.py public "<Desktop>/the trivarpu temple" https://thiruvarputemple.netlify.app/
Run it again after every change to public/index.html, then upload the folder to Netlify again.
"""
import base64
import re
import sys
from pathlib import Path

pub, out, site = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
html = (pub / 'index.html').read_text(encoding='utf-8')


def data(rel, mime):
    return f'data:{mime};base64,' + base64.b64encode((pub / rel).read_bytes()).decode('ascii')


def once(old, new, count=1):
    """replace text that must be there exactly `count` times, so a change to the page can't slip by"""
    global html
    n = html.count(old)
    if n != count:
        sys.exit(f'expected {count} of {old[:70]!r}, found {n}')
    html = html.replace(old, new)


photo = data('media/aarattu-1280.jpg', 'image/jpeg')

# the elephant photo: once, in the <img>; the 2244 px version is left out (it would double the size)
html, n = re.subn(r'<link rel="preload" as="image" href="media/aarattu-1280\.jpg"[^>]*>\n', '', html)
assert n == 1, 'preload link'
html, n = re.subn(r'(<img id="photo") src="media/aarattu-1280\.jpg" srcset="[^"]*" sizes="[^"]*"', rf'\1 src="{photo}"', html)
assert n == 1, 'photo img'
# the blurred copy behind it on wide screens reuses the same picture instead of a second copy
once('url(media/aarattu-1280.jpg)', 'none')
once('  <div class="scrim"></div>\n</div>\n',
     '  <div class="scrim"></div>\n</div>\n'
     '<script>document.querySelector(\'.backdrop\').style.backgroundImage = \'url("\' + document.getElementById(\'photo\').src + \'")\';</script>\n')

# betel leaves, the people in front, the temple photo, the elephant emblem
once("sheet.src = 'media/leaves.webp';", f"sheet.src = '{data('media/leaves.webp', 'image/webp')}';")
once("map.src = 'media/living.webp';", f"map.src = '{data('media/living.webp', 'image/webp')}';")
once("people.src = 'media/people-mask.png';", f"people.src = '{data('media/people-mask.png', 'image/png')}';")
once('src="media/temple-1000.jpg"', f'src="{data("media/temple-1000.jpg", "image/jpeg")}"')
once('src="media/elephant-128.webp"', f'src="{data("media/elephant-128.webp", "image/webp")}"', count=3)

# the tab icon and the shortcut icon (the bigger icons and the manifest stay as files beside it)
once('<link rel="icon" href="favicon-32.png"', f'<link rel="icon" href="{data("favicon-32.png", "image/png")}"')
once('<link rel="icon" href="icon-192.png"', f'<link rel="icon" href="{data("icon-192.png", "image/png")}"')

# this copy lives at the Netlify address: share it, and let WhatsApp find its preview there
once("const HOME_URL = 'https://ganasabha.pages.dev/';", f"const HOME_URL = '{site}';")
once('<meta property="og:url" content="https://ganasabha.pages.dev/">', f'<meta property="og:url" content="{site}">')
once('content="https://ganasabha.pages.dev/media/og-1200.jpg"', f'content="{site}media/og-1200.jpg"')

left = sorted(set(re.findall(r'''["'(]((?:media/)[^"')]+)''', html)))
assert not left, f'still pointing at files: {left}'
(out / 'index.html').write_text(html, encoding='utf-8', newline='\n')
print('wrote', out / 'index.html', round(len(html.encode('utf-8')) / 1024), 'KB')
