"use strict";
// Apply the last appearance before first paint without allowing inline scripts.
document.documentElement.dataset.theme = localStorage.getItem('livevoice-theme') || 'light';
document.documentElement.dataset.platform = localStorage.getItem('livevoice-platform') || 'tiktok';
