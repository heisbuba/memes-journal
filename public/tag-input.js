// <tag-input>: removable tag chips with suggestions; value is comma-separated text
class TagInput extends HTMLElement {
  static formAssociated = true;
  tags = [];
  suggestions = new Map();
  highlightedIndex = -1;

  connectedCallback() {
    if (this.textInput) return;
    this.innerHTML = `<div class="tag-box"><input aria-label="Review tags" placeholder="Add tag" autocomplete="off"></div><div class="tag-menu" hidden></div>`;
    [this.tagBox, this.menu] = this.children;
    this.textInput = this.tagBox.firstElementChild;
    this.textInput.oninput = () => this.showMenu(this.textInput.value.trim() ? 0 : -1);
    this.textInput.onfocus = () => this.showMenu(-1);
    this.textInput.onblur = () => (this.menu.hidden = true);
    this.textInput.onkeydown = event => this.handleKey(event);
    this.menu.onmousedown = event => {
      event.preventDefault();
      const option = event.target.closest("[data-tag]");
      if (option) this.addTag(option.dataset.tag);
    };
    this.tagBox.onclick = event => {
      const removeButton = event.target.closest("[data-remove]");
      if (removeButton) this.removeTag(+removeButton.dataset.remove);
      this.textInput.focus();
    };
  }

  get value() {
    return [...this.tags, this.textInput.value.trim()].filter(Boolean).join(", ");
  }

  set value(text) {
    this.tags = [];
    this.textInput.value = "";
    String(text).split(",").forEach(tag => this.pushTag(tag));
    this.renderChips();
  }

  formResetCallback() {
    this.value = "";
  }

  setSuggestions(trades) {
    this.suggestions = new Map();
    for (const trade of trades) {
      for (const tag of String(trade.Tags || "").split(",").map(part => part.trim()).filter(Boolean)) {
        const key = tag.toLowerCase();
        const known = this.suggestions.get(key) || { tag, count: 0 };
        known.count++;
        this.suggestions.set(key, known);
      }
    }
  }

  pushTag(text) {
    const key = text.trim().toLowerCase();
    if (!key || this.tags.some(tag => tag.toLowerCase() == key)) return;
    this.tags.push(this.suggestions.get(key)?.tag || text.trim());
  }

  addTag(text) {
    this.pushTag(text);
    this.textInput.value = "";
    this.renderChips();
    this.menu.hidden = true;
  }

  removeTag(index) {
    this.tags.splice(index, 1);
    this.renderChips();
  }

  handleKey(event) {
    const options = this.menu.hidden ? [] : [...this.menu.children];
    if (event.key == "Backspace" && !this.textInput.value) this.removeTag(this.tags.length - 1);
    else if ((event.key == "ArrowDown" || event.key == "ArrowUp") && options.length) {
      event.preventDefault();
      const step = event.key == "ArrowDown" ? 1 : -1;
      this.showMenu((Math.max(this.highlightedIndex, step > 0 ? -1 : 0) + step + options.length) % options.length);
    } else if (event.key == "Enter" || event.key == ",") {
      const highlighted = event.key == "Enter" ? options[this.highlightedIndex]?.dataset.tag : null;
      const text = highlighted || this.textInput.value.trim();
      if (!text && event.key == "Enter") return;
      event.preventDefault();
      this.addTag(text);
    } else if (event.key == "Escape") this.menu.hidden = true;
  }

  renderChips() {
    this.tagBox.querySelectorAll(".tag-chip").forEach(chip => chip.remove());
    this.tags.forEach((tag, index) => {
      const chip = document.createElement("span");
      chip.className = "tag-chip";
      chip.innerHTML = `<span></span><button type="button" data-remove="${index}">✕</button>`;
      chip.firstChild.textContent = tag;
      chip.lastChild.ariaLabel = "Remove " + tag;
      this.textInput.before(chip);
    });
  }

  showMenu(highlightedIndex) {
    const query = this.textInput.value.trim();
    const chosen = new Set(this.tags.map(tag => tag.toLowerCase()));
    const matches = [...this.suggestions]
      .filter(([key]) => !chosen.has(key) && key.includes(query.toLowerCase()))
      .sort((first, second) => second[1].count - first[1].count)
      .slice(0, 6)
      .map(([, { tag, count }]) => ({ tag, label: `${tag} · used ${count}×` }));
    if (query && !this.suggestions.has(query.toLowerCase())) matches.push({ tag: query, label: `+ Create “${query}”` });
    this.highlightedIndex = highlightedIndex;
    this.menu.replaceChildren(...matches.map((match, index) => {
      const option = document.createElement("div");
      option.dataset.tag = match.tag;
      option.textContent = match.label;
      option.classList.toggle("highlighted", index == highlightedIndex);
      return option;
    }));
    this.menu.hidden = !matches.length;
  }
}

customElements.define("tag-input", TagInput);
