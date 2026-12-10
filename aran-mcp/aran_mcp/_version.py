"""The package version, in a module of its own: ``_server`` reports it to MCP clients and cannot
import it from the package ``__init__``, which imports ``_server``. ``pyproject.toml`` reads it
too, as the installed package's version."""

__version__ = "0.1.0"
