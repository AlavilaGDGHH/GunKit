import base64
import json
from pathlib import Path

source = Path(__file__).resolve().parent
html = (source / 'index.template.html').read_text(encoding='utf-8')
wordmark = base64.b64encode((source / 'assets' / 'gunkit-wordmark.png').read_bytes()).decode('ascii')
html = html.replace('{{ GUNKIT WORDMARK }}', wordmark)
codemod = source / 'codemod'
components = [codemod / 'mod.wasm', *(codemod / 'components' / f'mod-{mask}.wasm' for mask in range(1, 8))]
wasm = [base64.b64encode(component.read_bytes()).decode('ascii') for component in components]
html = html.replace('/* CODE MOD ASSETS */', f'const weaponWasm = {json.dumps(wasm)};')
for marker, name in {
    'STYLES': 'style.css',
    'LOCALIZATION': 'localization.js',
    'CORE': 'core.js',
    'WORLD DATA': 'world-data.js',
    'AMMO': 'ammo.js',
    'WEAPON DPS': 'weapon-dps.js',
    'GAME DATA': 'game-data.js',
    'WEAPON SOUNDS': 'weapon-sounds.js',
    'WEAPON VFX': 'weapon-vfx.js',
    'MODEL IMPORT': 'model-import.js',
    'NIF RIG': 'nif-rig.js',
    'ATTACK TIMING': 'attack-timing.js',
    'NIF COLLISION': 'nif-collision.js',
    'RIG VIEWPORT': 'rig-viewport.js',
    'RIG GIZMO': 'rig-gizmo.js',
    'DDS': 'dds.js',
    'TEXTURE MATERIAL': 'texture-material.js',
    'APP': 'app.js',
    'TEXTURE UI': 'texture-ui.js',
    'TEMPLATE UNPACK': 'template-unpack.js',
    'RIG UI': 'rig-ui.js',
    'GUN MODS': 'gun-mods.js',
    'WORLD UI': 'world-ui.js',
    'PROJECT IO': 'project-io.js',
    'MATERIAL PREVIEW': 'material-preview.js',
}.items():
    html = html.replace(f'/* {marker} */', (source / name).read_text(encoding='utf-8').rstrip())
english = json.loads((source / 'translations' / 'en.json').read_text(encoding='utf-8'))
messages = json.dumps(english['messages'], ensure_ascii=False).replace('<', r'\u003c')
html = html.replace('/* ENGLISH MESSAGES */', messages)
# Keep the earlier artifact path available for saved links and the existing preview.
for filename in ('GunKit.html', 'NVForever-Weapon-Workbench.html'):
    (source.parent / filename).write_text(html, encoding='utf-8')
