UUID := topbar-mail@hjosugi.github.io
DEST := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

test:
	node --test test/*.test.mjs

pack:
	mkdir -p dist
	gnome-extensions pack extension --extra-source=feed.js --out-dir=dist --force

install:
	rm -rf $(DEST)
	mkdir -p $(DEST)
	cp extension/* $(DEST)/

.PHONY: test pack install
