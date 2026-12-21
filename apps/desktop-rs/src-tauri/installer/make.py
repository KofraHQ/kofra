"""Draws the Windows installer images (WiX and NSIS) from the Kofra brand files, and the macOS .dmg background.

Run from anywhere: python3 make.py <repo root>. Needs rsvg-convert and ImageMagick.
The .bmp files are what the installers use; the .svg files are their sources.
"""
import os, re, subprocess, sys
root=sys.argv[1]
logo=open(f'{root}/docs/brand/kofra-logo.svg').read()
word=re.search(r'<path transform="translate\(138 0\)" d="([^"]+)"',logo).group(1)
icon=open(f'{root}/docs/brand/kofra-icon.svg').read()
icon_inner=re.sub(r'<title>.*?</title>','',icon[icon.index('>',icon.index('<svg'))+1:icon.rindex('</svg>')])
out=f'{root}/apps/desktop-rs/src-tauri/installer'
def mark(fill="#FFFFFF"):
    return f'<rect x="22" y="20" width="76" height="14" rx="5" fill="#F59E0B"/><rect x="26" y="38" width="68" height="22" rx="6" fill="{fill}"/><rect x="26" y="64" width="68" height="22" rx="6" fill="{fill}"/><path d="M14 102q11.5-8 23 0t23 0t23 0t23 0" fill="none" stroke="{fill}" stroke-width="6" stroke-linecap="round"/>'
def waves(op): return f'<path d="M-20 0q20.5-12 41 0t41 0t41 0t41 0t41 0" fill="none" stroke="#FFFFFF" stroke-opacity="{op}" stroke-width="2"/>'
def panel(w,h):
    cx=w/2; top=h*0.27
    return f'''<defs><linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="#8A5A3B"/><stop offset="1" stop-color="#3E2316"/></linearGradient>
<radialGradient id="glow" cx="0.5" cy="0.3" r="0.6"><stop offset="0" stop-color="#F59E0B" stop-opacity=".2"/><stop offset="1" stop-color="#F59E0B" stop-opacity="0"/></radialGradient></defs>
<rect width="{w}" height="{h}" fill="url(#bg)"/><rect width="{w}" height="{h}" fill="url(#glow)"/>
<g transform="translate({cx-33.6} {top-11.2}) scale(0.56)">{mark()}</g>
<g transform="translate({cx-44.2} {top+62}) scale(0.44) translate(-6 -32)"><path d="{word}" fill="#FFFFFF"/></g>
<text x="{cx}" y="{top+105}" text-anchor="middle" font-family="Geist, Inter, sans-serif" font-size="12" font-weight="500" fill="#FFFFFF" fill-opacity=".75" letter-spacing="2">DESKTOP</text>
<g transform="translate(0 {h-38})">{waves(.10)}</g><g transform="translate(0 {h-22})">{waves(.06)}</g>'''
files={
 'wix-dialog':(493,312,f'<rect width="493" height="312" fill="#FFFFFF"/><svg width="164" height="312">{panel(164,312)}</svg>'),
 'wix-banner':(493,58,f'<rect width="493" height="58" fill="#FFFFFF"/><g transform="translate(441 7) scale(0.37)">{icon_inner}</g>'),
 'nsis-sidebar':(164,314,panel(164,314)),
 'nsis-header':(150,57,f'<rect width="150" height="57" fill="#FFFFFF"/><g transform="translate(102 9) scale(0.33)">{icon_inner}</g>'),
}
for name,(w,h,body) in files.items():
    open(f'{out}/{name}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{body}</svg>\n')
    subprocess.run(['rsvg-convert','-o',f'/tmp/kofra-installer-{name}.png',f'{out}/{name}.svg'],check=True)
    subprocess.run(['rsvg-convert','-z','3','-o',f'/tmp/kofra-installer-{name}@3x.png',f'{out}/{name}.svg'],check=True)
    subprocess.run(['convert',f'/tmp/kofra-installer-{name}.png','-background','white','-alpha','remove','-type','TrueColor',f'BMP3:{out}/{name}.bmp'],check=True)

# The macOS .dmg window's background (660x400, the icons sit at y=170 on top of it). Its source is
# dmg-background.svg, edited by hand.
subprocess.run(['rsvg-convert','-o',f'{out}/dmg-background.png',f'{out}/dmg-background.svg'],check=True)
