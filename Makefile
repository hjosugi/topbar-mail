UUID := topbar-mail@hjosugi.github.io
DEST := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

test:
	node --test test/*.test.mjs

pack:
	mkdir -p dist
	gnome-extensions pack extension --out-dir=dist --force \
		$(patsubst %,--extra-source=%,$(filter-out extension.js,$(notdir $(wildcard extension/*.js))))

install:
	rm -rf $(DEST)
	mkdir -p $(DEST)
	cp extension/* $(DEST)/

# What each account of this session returns, as counts only.
check:
	gjs -m tools/check.js

.PHONY: test pack install check
