// The start page: the globe and its one button.
import { globe } from "/globe.js";
const canvas = document.getElementById("globe"),
  button = document.getElementById("split"),
  g = globe(canvas);
if (g) {
  let open = false;
  const toggle = (on) => {
    open = on;
    button.textContent = on ? "Keep one" : "Split it";
    button.setAttribute("aria-pressed", String(on));
    return on ? g.open() : g.close();
  };
  button.onclick = () => toggle(!open);
  g.intro();
} else {
  canvas.replaceWith(document.querySelector(".brand svg").cloneNode(true));
  button.remove();
}
