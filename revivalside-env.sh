# RevivalSide macOS environment. Usage: source revivalside-env.sh
export DOTNET_ROOT="/opt/homebrew/opt/dotnet@8/libexec"
export PATH="$HOME/RevivalSide/.macos-bin:/opt/homebrew/opt/dotnet@8/bin:$PATH"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export CS_PYTHON_PATH="$HOME/RevivalSide/.venv/bin/python3"
export REVIVALSIDE_NATIVE_LIBRARY_DIR="$HOME/RevivalSide/.macos-native"
