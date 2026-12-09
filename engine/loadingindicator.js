/**
 * LoadingIndicator
 *
 * Full-screen overlay shown for the entire duration of a level switch. It is
 * created lazily and lives outside the game canvas so a half-rendered world is
 * never exposed behind it. The overlay swallows pointer/keyboard events, which
 * is a second line of defence against interacting with a non-ready world
 * (the engine also ignores input while a transition is in progress).
 */
class LoadingIndicator {
  constructor() {
    this.element = null;
    this.visible = false;
  }

  ensureElement() {
    if (this.element) {
      return this.element;
    }

    const overlay = document.createElement("div");
    overlay.id = "loadingOverlay";
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "assertive");

    const panel = document.createElement("div");
    panel.className = "loading-panel";

    const spinner = document.createElement("div");
    spinner.className = "loading-spinner";

    const label = document.createElement("div");
    label.className = "loading-label";
    label.textContent = "Loading city…";

    panel.appendChild(spinner);
    panel.appendChild(label);
    overlay.appendChild(panel);

    // Never let clicks/keys reach the canvas while a world is being swapped.
    const swallow = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    overlay.addEventListener("pointerdown", swallow);
    overlay.addEventListener("pointerup", swallow);
    overlay.addEventListener("click", swallow);
    overlay.addEventListener("keydown", swallow);
    overlay.addEventListener("keyup", swallow);

    overlay.style.display = "none";
    document.body.appendChild(overlay);

    this.element = overlay;
    return overlay;
  }

  show(levelName) {
    const overlay = this.ensureElement();
    const label = overlay.querySelector(".loading-label");
    if (label && levelName) {
      label.textContent = `Loading city ${levelName}…`;
    }
    overlay.style.display = "flex";
    this.visible = true;
  }

  hide() {
    if (!this.element) {
      this.visible = false;
      return;
    }
    this.element.style.display = "none";
    this.visible = false;
  }

  isVisible() {
    return this.visible;
  }
}
