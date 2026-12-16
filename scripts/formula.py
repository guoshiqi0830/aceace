"""Generate the tap formula from the exact two release archives."""
from hashlib import sha256
import json
from pathlib import Path

version = json.loads(Path("package.json").read_text())["version"]
base = f"https://github.com/guoshiqi0830/aceace/releases/download/v{version}"


def archive(platform):
    name = f"aceace-{platform}.tar.gz"
    checksum = sha256((Path("dist") / name).read_bytes()).hexdigest()
    return f'url "{base}/{name}"\n    sha256 "{checksum}"'


print(f'''class Aceace < Formula
  desc "Terminal Texas Hold'em arena for humans and AI agents"
  homepage "https://github.com/guoshiqi0830/aceace"
  version "{version}"
  license "MIT"

  on_macos do
    depends_on arch: :arm

    {archive("darwin-arm64")}
  end

  on_linux do
    depends_on arch: :x86_64

    {archive("linux-x64")}
  end

  def install
    bin.install "aceace"
    pkgshare.install "licenses", "LICENSE"
  end

  test do
    assert_equal version.to_s, shell_output("#{{bin}}/aceace --version").strip
  end
end''')
