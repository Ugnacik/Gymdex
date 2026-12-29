// iOS pans the visual viewport over a full-height page. Follow it as the keyboard
// opens, but don't lower a sheet or restore the catalog filters halfway through a tap.
const KEYBOARD_MIN_HEIGHT = 150;
const SETTLE_MS = 140;

export function followVisualViewport({ window, document }) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let keyboardHeight = 0;
  let padding = 0;
  let pending;
  let touching = false;
  let framePending = false;

  // Dropping all the extra space at the bottom would force Safari to scroll
  // backwards. Release only the part already below the layout viewport.
  function trimPadding() {
    if (padding <= keyboardHeight) return;
    const below = Math.max(0, root.scrollHeight - root.clientHeight - window.scrollY);
    padding = Math.max(keyboardHeight, padding - below);
    root.style.setProperty("--keyboard-height", `${padding}px`);
  }

  // Safari already reveals most inputs. Only move the sheet itself, by the
  // amount still obscured, and check the current focus after layout.
  function revealField() {
    if (framePending) return;
    framePending = true;
    window.requestAnimationFrame(() => {
      framePending = false;
      const field = document.activeElement;
      if (touching || pending || !field?.matches("textarea, select, input:not([type=checkbox],[type=radio])")) return;
      const sheet = field.closest(".sheet, dialog");
      if (!sheet || sheet.classList.contains("picker-catalog")) return;
      const bounds = sheet.getBoundingClientRect();
      const header = sheet.querySelector(":scope > .sheet-header");
      const top = Math.max(bounds.top, header?.getBoundingClientRect().bottom ?? 0, viewport.offsetTop) + 8;
      const bottom = Math.min(bounds.bottom, viewport.offsetTop + viewport.height) - 8;
      const box = field.getBoundingClientRect();
      if (box.top < top) sheet.scrollTop += box.top - top;
      else if (box.bottom > bottom) sheet.scrollTop += box.bottom - bottom;
    });
  }

  function apply() {
    pending = null;
    const inset = root.clientHeight - viewport.height;
    const next = inset > KEYBOARD_MIN_HEIGHT ? inset : 0;
    const opening = next > keyboardHeight;
    keyboardHeight = next;
    root.style.setProperty("--viewport-top", `${Math.max(0, viewport.offsetTop)}px`);
    root.style.setProperty("--viewport-bottom", `${Math.max(0, inset - viewport.offsetTop)}px`);
    root.style.setProperty("--viewport-height", `${viewport.height}px`);
    root.toggleAttribute("data-keyboard", Boolean(next));
    padding = Math.max(padding, next);
    root.style.setProperty("--keyboard-height", `${padding}px`);
    trimPadding();
    if (opening) revealField();
  }

  function update() {
    window.clearTimeout(pending);
    if (keyboardHeight && (touching || root.clientHeight - viewport.height < keyboardHeight)) {
      pending = window.setTimeout(() => {
        if (!touching) apply();
      }, SETTLE_MS);
    } else apply();
  }

  function release() {
    touching = false;
    if (pending) update();
  }
  // Select after the first tap places the caret. A second tap can edit one digit.
  let replaceOnTap;
  document.addEventListener("pointerdown", event => {
    replaceOnTap = null;
    const field = event.target;
    if (event.pointerType === "touch" && field.matches(".set-inputs input[name=weight], .set-inputs input[name=result]")) {
      if (field !== document.activeElement) replaceOnTap = field;
      else if (field.selectionStart === 0 && field.selectionEnd === field.value.length) {
        // Release the selection before the browser handles a tap inside it.
        field.setSelectionRange(field.value.length, field.value.length);
      }
    }
    touching = true;
    // Adjusting this Set should not dismiss the keyboard between taps.
    const button = event.target?.closest?.("[data-weight-delta], [data-rep-delta], .fill-previous");
    if (button?.form && document.activeElement?.form === button.form &&
        document.activeElement.matches("input[name=weight], input[name=result]")) event.preventDefault();
  }, true);
  document.addEventListener("click", event => {
    if (replaceOnTap && event.target === replaceOnTap && document.activeElement === replaceOnTap) {
      replaceOnTap.select();
    }
    replaceOnTap = null;
  }, true);
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  document.addEventListener("focusin", revealField);
  window.addEventListener("scroll", trimPadding);
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  apply();
}
