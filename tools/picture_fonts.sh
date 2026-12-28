#!/bin/sh
# Fonts for the pictures of the screens on a GitHub runner. The app asks for the fonts of the system. The runner
# has only DejaVu, far wider than Segoe UI and Georgia: the pictures did not look like the app on Windows.
set -e
sudo apt-get install -y -q fonts-open-sans fonts-noto-core >/dev/null
mkdir -p ~/.config/fontconfig
{
  echo '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>'
  while IFS=: read -r asked drawn; do
    echo "<match target=\"pattern\"><test name=\"family\"><string>$asked</string></test>"
    echo "<edit name=\"family\" mode=\"assign\" binding=\"strong\"><string>$drawn</string></edit></match>"
  done <<LIST
Segoe UI:Open Sans
system-ui:Open Sans
sans-serif:Open Sans
sans:Open Sans
Georgia:Noto Serif
LIST
  echo '</fontconfig>'
} > ~/.config/fontconfig/fonts.conf
fc-cache -f
fc-match "Segoe UI" | grep -q "Open Sans"
fc-match "Georgia" | grep -q "Noto Serif"
