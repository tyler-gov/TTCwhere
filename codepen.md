# Showing TTC Where on CodePen

CodePen is for small single-file pieces, so the app itself lives on GitHub Pages and the Pen
shows it in a frame. Nothing in the Pen needs updating when the app changes.

1. Publish the app to GitHub Pages first (see the README).
2. Create a new Pen and paste the two parts below, replacing `<user>` and `<repo>` with yours.
3. For the most legible result, use CodePen's **Full Page** view when you share it.

## HTML panel

```html
<iframe
  src="https://<user>.github.io/<repo>/"
  title="TTC Where: Toronto's buses and streetcars, live"
  allow="geolocation"
  loading="lazy"></iframe>
```

For the city-wide view, use `https://<user>.github.io/<repo>/wall.html` instead.

## CSS panel

```css
html, body { margin: 0; height: 100%; background: #181715; }
iframe { display: block; width: 100%; height: 100vh; border: 0; }
```

## What to expect

- **Finding your nearest stop may not work** inside CodePen, because the Pen's own frame may not
  pass location permission through. The app then opens at King and Spadina, and search works.
- **Day and night** follow Toronto's sunrise and sunset. To fix one for a demo, add `?theme=day` or
  `?theme=night` to the address in `src`.
- **Wall view in a Pen** is fine for a demo, but use the Pages address directly on a real screen:
  CodePen's toolbar takes space and the screen can't be kept awake from inside a Pen.
