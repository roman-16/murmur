{
  description = "Voice dictation and recording for GNOME: press a shortcut, speak, and the words land in the focused text field, or record everything you hear and say and get its transcript";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "aarch64-linux"
        "x86_64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      metadata = nixpkgs.lib.importJSON ./metadata.json;
      release = nixpkgs.lib.importJSON ./flake.release.json;
    in
    {
      packages = forAllSystems (
        pkgs:
        let
          inherit (pkgs) lib;
          machine = pkgs.stdenv.hostPlatform.parsed.cpu.name;
          pinned = builtins.filter (file: (file.machine or machine) == machine) release.files;
          fetched =
            file:
            pkgs.fetchurl {
              inherit (file) name sha256 url;
            };
          isWheel = file: lib.hasSuffix ".whl" file.name;
          wheel =
            file:
            let
              parts = lib.splitString "-" file.name;
            in
            pkgs.python3Packages.buildPythonPackage {
              pname = builtins.elemAt parts 0;
              version = builtins.elemAt parts 1;
              format = "wheel";
              src = fetched file;
              nativeBuildInputs = [ pkgs.autoPatchelfHook ];
              buildInputs = [
                pkgs.stdenv.cc.cc.lib
                pkgs.vulkan-loader
              ];
              dontCheckRuntimeDeps = true;
            };
          python = pkgs.python3.withPackages (_: map wheel (builtins.filter isWheel pinned));
          helpers = builtins.filter (file: !isWheel file) pinned;
        in
        {
          default = pkgs.stdenvNoCC.mkDerivation {
            pname = "gnome-shell-extension-murmur";
            inherit (release) version;

            src = pkgs.fetchurl {
              name = "murmur-${release.version}.shell-extension.zip";
              url = "https://github.com/roman-16/murmur/releases/download/v${release.version}/${metadata.uuid}.shell-extension.zip";
              inherit (release) sha256;
            };

            dontUnpack = true;

            nativeBuildInputs = [
              pkgs.glib.dev
              pkgs.unzip
            ];

            installPhase = ''
              runHook preInstall
              extension=$out/share/gnome-shell/extensions/${metadata.uuid}
              install -d $extension/engine/files
              unzip -q $src -d $extension
              glib-compile-schemas --strict $extension/schemas
              ln --symbolic ${python}/bin/python3 $extension/engine/python
              ${lib.concatMapStrings (
                file: "ln --symbolic ${fetched file} $extension/engine/files/${file.name}\n"
              ) helpers}
              runHook postInstall
            '';

            doInstallCheck = true;
            installCheckPhase = ''
              runHook preInstallCheck
              HOME=$TMPDIR $out/share/gnome-shell/extensions/${metadata.uuid}/engine/python -m murmur_engine status
              runHook postInstallCheck
            '';

            # Home Manager reads the UUID off the package to enable the extension.
            passthru.extensionUuid = metadata.uuid;

            meta = {
              description = "Voice dictation and recording for GNOME";
              homepage = metadata.url;
              license = pkgs.lib.licenses.mit;
              platforms = systems;
            };
          };
        }
      );

      formatter = forAllSystems (pkgs: pkgs.nixfmt);
    };
}
