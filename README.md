# ROT13 — plugin globale per Thymer

Aggiunge due comandi alla Command Palette (Ctrl/Cmd+P):

- **ROT13: Selection**: applica ROT13 al testo selezionato, anche su più righe.
- **ROT13: Whole page**: applica ROT13 a tutte le righe della pagina attiva (il titolo resta invariato).

Cambia solo il testo (normale, grassetto, corsivo, codice e titolo dei link con titolo). URL, hashtag, menzioni, riferimenti, date e icone restano invariati. ROT13 si annulla da solo: basta rilanciare lo stesso comando.

## Installazione

1. In Thymer: Command Palette → **Plugins** → **Add Plugin** → **Create a Plugin** (plugin globale).
2. In **Custom Code** cancella tutto il modello già presente (`class Plugin … onLoad() { … }`) e incolla `plugin.js` al suo posto. Non va incollato dentro `onLoad()`. Poi incolla `plugin.json` in **Configuration** e fai **Preview → Save**.

Altrimenti pubblica questa cartella su GitHub e installala da **Install from URL** (usa `thymer-plugin.json`).

## Test

```bash
node --test
```

Coprono la logica pura (ROT13 e trasformazione dei segmenti). La lettura della selezione dipende dal DOM di Thymer, perché l'SDK non offre un'API per la selezione: va provata nell'app.

## Installazione da URL

Come amministratore del workspace: **Plugins → Add plugin → Install from URL** e incolla:

```
https://github.com/han-rucan/thymer-plugin-rot13
```
