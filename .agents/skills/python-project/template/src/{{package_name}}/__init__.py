"""Public interface of the {{package_name}} package.

Everything a caller should depend on is re-exported here, so the internal module
layout can move without breaking imports.
"""

from {{package_name}}.core import Bucket, EmptyInputError, group_balanced, normalise

__all__ = ["Bucket", "EmptyInputError", "group_balanced", "normalise"]

__version__ = "0.1.0"
