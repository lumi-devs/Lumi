{ pkgs ? import <nixpkgs> {} }:
pkgs.mkShell {
  nativeBuildInputs = with pkgs; [
    nodejs_24
    bun
    python3
    pkg-config
    cairo
    pango
    gdk-pixbuf
    libuuid
    glib
    libtool
    automake
    autoconf
    nasm
    gnumake
    gcc
    glibc
  ];
  
  shellHook = ''
    export PKG_CONFIG_PATH="${pkgs.cairo.dev}/lib/pkgconfig:${pkgs.pango.dev}/lib/pkgconfig:${pkgs.gdk-pixbuf.dev}/lib/pkgconfig:${pkgs.glib.dev}/lib/pkgconfig:${pkgs.libuuid.dev}/lib/pkgconfig:''${PKG_CONFIG_PATH:-}"
    export LD_LIBRARY_PATH="${pkgs.cairo.out}/lib:${pkgs.pango.out}/lib:${pkgs.gdk-pixbuf.out}/lib:${pkgs.glib.out}/lib:${pkgs.libuuid.out}/lib:''${LD_LIBRARY_PATH:-}"
    export LIBRARY_PATH="${pkgs.cairo.dev}/lib:${pkgs.pango.dev}/lib:${pkgs.gdk-pixbuf.dev}/lib:${pkgs.glib.dev}/lib:${pkgs.libuuid.dev}/lib:''${LIBRARY_PATH:-}"
    export CPATH="${pkgs.cairo.dev}/include:${pkgs.pango.dev}/include:${pkgs.gdk-pixbuf.dev}/include:${pkgs.glib.dev}/include:${pkgs.libuuid.dev}/include:''${CPATH:-}"
  '';
}
