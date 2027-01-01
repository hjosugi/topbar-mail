UUID := topbar-mail@hjosugi.github.io
DEST := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

test:
	node --test test/*.test.mjs

pack:
	mkdir -p dist
	gnome-extensions pack extension --out-dir=dist --force \
		$(patsubst %,--extra-source=%,$(filter-out extension.js prefs.js,$(notdir $(wildcard extension/*.js))))

install:
	glib-compile-schemas --strict --dry-run extension/schemas
	mkdir -p "$(DEST)/schemas"
	cp extension/*.js extension/metadata.json "$(DEST)/"
	cp extension/schemas/*.xml "$(DEST)/schemas/"
	glib-compile-schemas --strict "$(DEST)/schemas"

# What each account of this session returns, as counts only.
check:
	gjs -m tools/check.js

.PHONY: test pack install check
