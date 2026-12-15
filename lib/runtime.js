"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.errorMessage = errorMessage;
function errorMessage(err) {
    return err instanceof Error ? err.message : String(err);
}
