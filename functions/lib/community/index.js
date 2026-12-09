"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.communityPurgeRemoved = exports.communityAiRank = exports.adminCommunityStats = exports.adminCommunityUnban = exports.adminCommunityBan = exports.adminCommunitySetStatus = exports.adminCommunityList = exports.communityDelete = exports.communityApplied = exports.communityReport = exports.communityReview = exports.communitySubmit = exports.communityRename = exports.communityRegister = exports.communityGet = exports.communityList = void 0;
// Community library of looks and sequences — see api.ts (public HTTP),
// admin.ts (moderation callables) and aiRank.ts (nightly Claude pass).
var api_1 = require("./api");
Object.defineProperty(exports, "communityList", { enumerable: true, get: function () { return api_1.communityList; } });
Object.defineProperty(exports, "communityGet", { enumerable: true, get: function () { return api_1.communityGet; } });
Object.defineProperty(exports, "communityRegister", { enumerable: true, get: function () { return api_1.communityRegister; } });
Object.defineProperty(exports, "communityRename", { enumerable: true, get: function () { return api_1.communityRename; } });
Object.defineProperty(exports, "communitySubmit", { enumerable: true, get: function () { return api_1.communitySubmit; } });
Object.defineProperty(exports, "communityReview", { enumerable: true, get: function () { return api_1.communityReview; } });
Object.defineProperty(exports, "communityReport", { enumerable: true, get: function () { return api_1.communityReport; } });
Object.defineProperty(exports, "communityApplied", { enumerable: true, get: function () { return api_1.communityApplied; } });
Object.defineProperty(exports, "communityDelete", { enumerable: true, get: function () { return api_1.communityDelete; } });
var admin_1 = require("./admin");
Object.defineProperty(exports, "adminCommunityList", { enumerable: true, get: function () { return admin_1.adminCommunityList; } });
Object.defineProperty(exports, "adminCommunitySetStatus", { enumerable: true, get: function () { return admin_1.adminCommunitySetStatus; } });
Object.defineProperty(exports, "adminCommunityBan", { enumerable: true, get: function () { return admin_1.adminCommunityBan; } });
Object.defineProperty(exports, "adminCommunityUnban", { enumerable: true, get: function () { return admin_1.adminCommunityUnban; } });
Object.defineProperty(exports, "adminCommunityStats", { enumerable: true, get: function () { return admin_1.adminCommunityStats; } });
var aiRank_1 = require("./aiRank");
Object.defineProperty(exports, "communityAiRank", { enumerable: true, get: function () { return aiRank_1.communityAiRank; } });
var purge_1 = require("./purge");
Object.defineProperty(exports, "communityPurgeRemoved", { enumerable: true, get: function () { return purge_1.communityPurgeRemoved; } });
//# sourceMappingURL=index.js.map