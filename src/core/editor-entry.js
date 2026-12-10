// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { installEditor } from './install-editor.js';

// Each classic script element hands its own loader one editor factory.
// The loader checks the build stamp before installing it.
document.currentScript.decklightEditor = { version: __DECKLIGHT_VERSION__, installEditor };
