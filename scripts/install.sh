#!/usr/bin/env bash
# ===========================================================================
#  Aran Stack — Installer Script
#  Provides an interactive, premium installation experience.
# ===========================================================================
set -euo pipefail

# The palette and the log_* printers.
# shellcheck source=scripts/_lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"

# confirm QUESTION: true only for an explicit y/Y on a terminal. A closed or redirected stdin
# answers no, so nothing is installed that nobody agreed to.
confirm() {
    local reply=""
    [ -t 0 ] || return 1
    read -r -p "👉 $1 [y/N]: " reply || return 1
    [[ $reply =~ ^[Yy]$ ]]
}

# 1. Print Header
printf "\033[H\033[2J"
echo "=========================================="
# Brand primary violet color representation for logo
echo -e "\033[38;2;139;92;246m   Aran Installation Script\033[0m"
echo "=========================================="
echo ""

# 2. System information
SHELL_NAME=$(basename "$SHELL")
log_info "System: $(uname -s) $(uname -r)"
log_info "Shell: $SHELL_NAME"
echo ""

# 3. Check and Install uv (Python Package Installer)
log_info "Checking python package installer 'uv'..."
if command -v uv >/dev/null 2>&1; then
    log_success "uv is already installed ($(uv --version))"
else
    # Optional: the Makefile falls back to python -m venv and pip without it.
    if command -v brew >/dev/null 2>&1; then
        UV_INSTALL="brew install uv"
    else
        UV_INSTALL="curl -LsSf https://astral.sh/uv/install.sh | sh"
    fi
    log_warn "uv is not installed. It is optional: it makes the Python environment setup faster."
    if confirm "Install it now with: $UV_INSTALL ?"; then
        eval "$UV_INSTALL"
        log_success "uv installed successfully!"
    else
        echo "   Skipped. To install it later, run: $UV_INSTALL"
    fi
fi

# 4. Check Docker status
log_info "Checking Docker environment..."
if command -v docker >/dev/null 2>&1; then
    if docker info >/dev/null 2>&1; then
        log_success "Docker daemon is running"
    else
        log_warn "Docker is installed, but the daemon is not running. Please start Docker Desktop."
    fi
else
    log_warn "Docker is not installed. Please install Docker Desktop to run data lake and infra dependencies."
fi

# 5. Check Node.js status
log_info "Checking Node.js..."
if command -v node >/dev/null 2>&1; then
    NODE_VERSION=$(node -v)
    NODE_MAJOR=$(node_major)
    if [ "$NODE_MAJOR" -ge 22 ]; then
        log_success "Node.js $NODE_VERSION is already installed (>= 22)"
    else
        log_warn "Node.js $NODE_VERSION is installed, but version >= 22 is recommended."
    fi
else
    log_warn "Node.js is not installed. The web client needs version 22 or newer."
    if command -v brew >/dev/null 2>&1; then
        if confirm "Install it now with: brew install node ?"; then
            brew install node
            log_success "Node.js installed successfully!"
        else
            echo "   Skipped. To install it later, run: brew install node"
        fi
    else
        echo "   Install it from https://nodejs.org or with your package manager."
    fi
fi

# 6. Check JDK 25 (Project rule)
log_info "Checking JDK installation..."
if command -v java >/dev/null 2>&1; then
    JAVA_VER=$(java -version 2>&1 | head -n 1 | cut -d'"' -f2 | cut -d'.' -f1)
    # Check if JAVA_VER is numeric
    if [[ "$JAVA_VER" =~ ^[0-9]+$ ]]; then
        if [ "$JAVA_VER" -ge 25 ]; then
            log_success "Java JDK $JAVA_VER is installed (>= 25)"
        else
            log_warn "Java JDK $JAVA_VER is installed, but version >= 25 is required."
        fi
    else
        # Fallback for newer java versions formatting
        log_success "Java is installed: $(java -version 2>&1 | head -n 1)"
    fi
else
    log_warn "Java JDK is not installed. Please install JDK 25+."
fi

echo ""
# 7. Path integration (Symlinking the aran CLI)
log_info "Installing 'aran' command line utility..."
# The CLI is the repo-root `aran`.
SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/aran"

# Make sure command is executable
chmod +x "$SCRIPT_PATH"

# The shell startup file an alias goes into, relative to $HOME. A bash login shell that finds
# ~/.bash_profile stops reading ~/.profile, so creating one on Linux would drop whatever the
# user's ~/.profile sets, PATH above all. macOS opens login shells, where ~/.bash_profile is the
# convention.
if [ "$SHELL_NAME" = "zsh" ]; then
    RC_FILE=.zshrc
elif [ -f "$HOME/.bash_profile" ] || [ "$(uname -s)" = "Darwin" ]; then
    RC_FILE=.bash_profile
else
    RC_FILE=.bashrc
fi

# Appends the alias to ~/$1 unless that file already has one.
add_alias() {
    grep -q "alias aran=" "$HOME/$1" 2>/dev/null || echo "alias aran='$SCRIPT_PATH'" >> "$HOME/$1"
}

# Try to symlink to /usr/local/bin
if [ -d "/usr/local/bin" ] && [ -w "/usr/local/bin" ]; then
    ln -sf "$SCRIPT_PATH" /usr/local/bin/aran
    log_success "Globally symlinked 'aran' command to /usr/local/bin/aran"
else
    log_warn "Cannot write to /usr/local/bin directly without sudo."
    echo -e "   We can either use ${BOLD}sudo${RESET} to symlink it globally, or add an alias to your ${BOLD}~/$RC_FILE${RESET}."
    
    # Read user input if interactive, or default to sudo if possible
    # In headless/non-interactive, fallback to adding alias
    if [ -t 0 ]; then
        read -p "👉 Would you like to use sudo to install globally? (y/n): " -n 1 -r
        echo ""
        if [[ $REPLY =~ ^[Yy]$ ]]; then
            sudo ln -sf "$SCRIPT_PATH" /usr/local/bin/aran
            log_success "Globally symlinked 'aran' command to /usr/local/bin/aran"
        else
            # Fallback to ZSH / Bash alias
            add_alias "$RC_FILE"
            log_success "Added alias to ~/$RC_FILE (run 'source ~/$RC_FILE' to apply)"
        fi
    else
        # Non-interactive fallback: write alias
        add_alias "$RC_FILE"
        log_success "Added alias to ~/$RC_FILE (non-interactive fallback)"
    fi
fi

# 8. Setup shell autocompletions for zsh/bash
log_info "Configuring shell completions for 'aran'..."
if [ "$SHELL_NAME" = "zsh" ]; then
    # Guarded: compdef exists only after compinit, and an unguarded call prints
    # "command not found: compdef" in every new shell of a .zshrc that never loads it.
    COMP_LINE="(( \$+functions[compdef] )) && compdef '_arguments \"1: :(start stop restart status install admin help)\"' aran"
    if grep -qxF "compdef '_arguments \"1: :(start stop restart status install admin help)\"' aran" ~/.zshrc 2>/dev/null; then
        log_warn "~/.zshrc has an unguarded 'compdef … aran' line from an earlier install; remove it."
    fi
    if ! grep -qF "$COMP_LINE" ~/.zshrc 2>/dev/null; then
        echo "$COMP_LINE" >> ~/.zshrc
        log_success "Added autocomplete functions to ~/.zshrc"
    else
        log_success "Autocomplete functions are already configured in ~/.zshrc"
    fi
fi

# 9. Final success banner
echo ""
echo "=========================================="
log_success "Installation completed successfully!"
echo "=========================================="
echo ""
echo -e "You can now run: ${BOLD}${PRIMARY}aran status${RESET} or ${BOLD}${PRIMARY}aran start${RESET}"
echo ""
