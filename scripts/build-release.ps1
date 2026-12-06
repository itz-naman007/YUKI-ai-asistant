# Builds the release installer with local paths stripped from the binary.
# Rust embeds source-file paths (e.g. C:\Users\<you>\.cargo\registry\...) in panic/location strings;
# --remap-path-prefix rewrites them so the shared .exe does not reveal your username or folders.
$root = Split-Path -Parent $PSScriptRoot
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { "$env:USERPROFILE\.cargo" }
$rustupHome = if ($env:RUSTUP_HOME) { $env:RUSTUP_HOME } else { "$env:USERPROFILE\.rustup" }
# CARGO_ENCODED_RUSTFLAGS uses 0x1f as separator, so paths with spaces stay intact.
Remove-Item Env:RUSTFLAGS -ErrorAction SilentlyContinue
$env:CARGO_ENCODED_RUSTFLAGS = @(
  "--remap-path-prefix=$cargoHome=cargo",
  "--remap-path-prefix=$rustupHome=rustup",
  "--remap-path-prefix=$root=yuki",
  "--remap-path-prefix=$env:USERPROFILE=user"
) -join [char]0x1f
Set-Location $root
cmd /c "npx tauri build 2>&1"
if ($LASTEXITCODE -ne 0) { Write-Host "build failed"; exit $LASTEXITCODE }

# Verify: no trace of the username / home folder / PC name in the shipped binary.
$exe = Join-Path $root "src-tauri\target\release\yuki.exe"
$bytes = [System.IO.File]::ReadAllBytes($exe)
$text = [System.Text.Encoding]::ASCII.GetString($bytes) + [System.Text.Encoding]::Unicode.GetString($bytes)
$leaks = @($env:USERNAME, $env:USERPROFILE, $env:COMPUTERNAME, $root) | Where-Object { $_ -and $text.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
if ($leaks) { Write-Error "Personal strings still present in yuki.exe: $($leaks -join ', ')"; exit 1 } else { "Clean: no username, home path, PC name or project path in yuki.exe" }

# Portable folder + installer in release (not committed; attach them to a GitHub Release).
$out = Join-Path $root "release/Yuki"
New-Item -ItemType Directory -Force "$out/helpers" | Out-Null
Copy-Item $exe "$out/Yuki.exe" -Force
Copy-Item (Join-Path $root "src-tauri/helpers/yuki-kokoro.exe") "$out/helpers/" -Force
Copy-Item (Join-Path $root "src-tauri/target/release/bundle/nsis/Yuki_*-setup.exe") (Join-Path $root "release") -Force
"Done: $out"
