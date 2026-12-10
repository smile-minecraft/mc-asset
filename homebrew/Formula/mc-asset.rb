# v0.6.0 published asset: sha256 below matches the GitHub Release
# tarball `mc-asset-0.6.0.tar.gz` (digest verified against the published
# asset and its `.sha256` companion). Re-verify with
# `shasum -a 256 mc-asset-0.6.0.tar.gz` before any tap update.
class McAsset < Formula
  desc "Pixel-native Minecraft asset toolchain"
  homepage "https://github.com/smile-minecraft/mc-asset"
  url "https://github.com/smile-minecraft/mc-asset/releases/download/v0.6.0/mc-asset-0.6.0.tar.gz"
  sha256 "cb9baaa86c5c362508beadcf794672d92612a4dca423f2fbb78a7a49df186d63"
  license "MIT"

  depends_on "node"

  def install
    # Keep the "bin" and "dist" directories intact: bin/mc-asset.js hands off
    # to ../dist/mc-asset.js, so installing the launcher file on its own
    # would break the relative import.
    libexec.install "bin", "dist", "skills", "LICENSE", "THIRD_PARTY_NOTICES.md"
    # write_exec_script derives the wrapper name from the source basename, so
    # it would install bin/mc-asset.js instead of the documented bin/mc-asset
    # command. Symlink with a rename instead: the launcher keeps its Node
    # shebang and stays executable, and ../dist keeps resolving from libexec.
    bin.install_symlink libexec/"bin/mc-asset.js" => "mc-asset"
  end

  test do
    (testpath/"tiny.grid").write <<~EOS
      ; Hand-authored ASCII grid: 4x4 mark.
      [palette]
      . = transparent
      S = #ADB7C0FF

      [grid]
      .SS.
      SSSS
      SSSS
      .SS.
    EOS
    system bin/"mc-asset", "render", testpath/"tiny.grid", "--output", testpath/"tiny.png"
    assert_predicate testpath/"tiny.png", :exist?
    system bin/"mc-asset", "analyze", testpath/"tiny.png"
    system bin/"mc-asset", "validate", testpath/"tiny.png"
  end
end
