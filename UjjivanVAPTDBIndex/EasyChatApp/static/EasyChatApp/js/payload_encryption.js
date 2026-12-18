/**
 * Hybrid payload encryption for chatbot traffic.
 * AES-256-CBC body + RSA-OAEP(SHA-256) wrapped key (never sent in plaintext).
 *
 * Request:  v2.<id>.<wrappedKeyB64>.<cipherB64>.<ivB64>
 * Response: v2.<id>.<cipherB64>.<ivB64>
 */
(function (global) {
    var POOL_SIZE = 24;
    var aesKeyPool = [];
    var pendingKeys = {};
    var rsaPublicKey = null;
    var initPromise = null;
    var requestSeq = 0;

    function getCryptoJs() {
        return global.EasyChatCryptoJS || global.CryptoJS;
    }

    function bytesToBase64(bytes) {
        var binary = "";
        for (var i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    function base64ToBytes(b64) {
        var binary = atob(b64);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    function u8ToWordArray(u8) {
        var CryptoJS = getCryptoJs();
        var words = [];
        for (var i = 0; i < u8.length; i += 4) {
            words.push(
                ((u8[i] || 0) << 24) |
                ((u8[i + 1] || 0) << 16) |
                ((u8[i + 2] || 0) << 8) |
                ((u8[i + 3] || 0))
            );
        }
        return CryptoJS.lib.WordArray.create(words, u8.length);
    }

    function pemToArrayBuffer(pem) {
        var b64 = pem
            .replace(/-----BEGIN PUBLIC KEY-----/g, "")
            .replace(/-----END PUBLIC KEY-----/g, "")
            .replace(/\s+/g, "");
        var binary = atob(b64);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
    }

    function nextRequestId() {
        requestSeq += 1;
        return requestSeq.toString(36) + Math.floor(Math.random() * 1e9).toString(36);
    }

    function createPoolEntry() {
        var CryptoJS = getCryptoJs();
        if (!rsaPublicKey || !CryptoJS || !global.crypto || !global.crypto.subtle) {
            return Promise.reject(new Error("Payload crypto not ready"));
        }
        var aesKeyBytes = new Uint8Array(32);
        global.crypto.getRandomValues(aesKeyBytes);
        return global.crypto.subtle
            .encrypt({ name: "RSA-OAEP" }, rsaPublicKey, aesKeyBytes)
            .then(function (wrapped) {
                return {
                    id: nextRequestId(),
                    aesKeyBytes: aesKeyBytes,
                    wrappedKeyB64: bytesToBase64(new Uint8Array(wrapped)),
                };
            });
    }

    function refillPool() {
        if (!rsaPublicKey) {
            return Promise.resolve();
        }
        var tasks = [];
        while (aesKeyPool.length + tasks.length < POOL_SIZE) {
            tasks.push(
                createPoolEntry().then(function (entry) {
                    aesKeyPool.push(entry);
                }).catch(function () {
                    /* ignore refill errors; encrypt will surface them */
                })
            );
        }
        return Promise.all(tasks);
    }

    function takePoolEntry() {
        if (aesKeyPool.length === 0) {
            return null;
        }
        var entry = aesKeyPool.shift();
        refillPool();
        return entry;
    }

    function initPayloadEncryption(publicKeyPem) {
        if (initPromise) {
            return initPromise;
        }
        if (!publicKeyPem || !global.crypto || !global.crypto.subtle) {
            initPromise = Promise.reject(new Error("Web Crypto / public key unavailable"));
            return initPromise;
        }
        initPromise = global.crypto.subtle
            .importKey(
                "spki",
                pemToArrayBuffer(publicKeyPem),
                { name: "RSA-OAEP", hash: "SHA-256" },
                false,
                ["encrypt"]
            )
            .then(function (key) {
                rsaPublicKey = key;
                return refillPool();
            });
        return initPromise;
    }

    function ensureInitialized() {
        if (rsaPublicKey) {
            return Promise.resolve();
        }
        var pem = global.EASYCHAT_PAYLOAD_PUBLIC_KEY;
        if (!pem) {
            return Promise.reject(new Error("EASYCHAT_PAYLOAD_PUBLIC_KEY missing"));
        }
        return initPayloadEncryption(pem);
    }

    function hybridEncrypt(plainText) {
        var CryptoJS = getCryptoJs();
        var entry = takePoolEntry();
        if (!entry || !CryptoJS) {
            throw new Error("Hybrid encryption key pool empty; call ensurePayloadEncryptionReady first");
        }
        pendingKeys[entry.id] = entry.aesKeyBytes;
        var iv = CryptoJS.lib.WordArray.random(16);
        var encrypted = CryptoJS.AES.encrypt(
            CryptoJS.enc.Utf8.parse(plainText),
            u8ToWordArray(entry.aesKeyBytes),
            { iv: iv }
        );
        return [
            "v2",
            entry.id,
            entry.wrappedKeyB64,
            encrypted.toString(),
            CryptoJS.enc.Base64.stringify(iv),
        ].join(".");
    }

    function hybridDecrypt(payload) {
        var CryptoJS = getCryptoJs();
        if (!CryptoJS || typeof payload !== "string" || payload.indexOf("v2.") !== 0) {
            return null;
        }
        var parts = payload.split(".");
        // Response: v2.id.cipher.iv
        if (parts.length === 4 && parts[0] === "v2") {
            var respId = parts[1];
            var aesKey = pendingKeys[respId];
            if (!aesKey) {
                throw new Error("Missing AES key for response id " + respId);
            }
            delete pendingKeys[respId];
            var decrypted = CryptoJS.AES.decrypt(parts[2], u8ToWordArray(aesKey), {
                iv: CryptoJS.enc.Base64.parse(parts[3]),
            });
            return decrypted.toString(CryptoJS.enc.Utf8);
        }
        return null;
    }

    /**
     * Compact KEY.CIPHERTEXT.IV for iframe query-string values only
     * (nginx large_client_header_buffers). Never use for XHR transport —
     * server DecryptVariable rejects this envelope with unsupported_envelope.
     */
    function legacyEncrypt(plainText) {
        var CryptoJS = getCryptoJs();
        var characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        var key = "";
        var randomValues = new Uint8Array(16);
        if (global.crypto && global.crypto.getRandomValues) {
            global.crypto.getRandomValues(randomValues);
        }
        for (var i = 0; i < 16; i++) {
            key += characters.charAt((randomValues[i] || Math.floor(Math.random() * 62)) % characters.length);
        }
        var iv = CryptoJS.lib.WordArray.random(16);
        var encrypted = CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(plainText), CryptoJS.enc.Utf8.parse(key), {
            iv: iv,
        });
        return key + "." + encrypted.toString() + "." + CryptoJS.enc.Base64.stringify(iv);
    }

    function legacyDecrypt(msgString) {
        var CryptoJS = getCryptoJs();
        var payload = msgString.split(".");
        if (payload.length !== 3 || !payload[0] || !payload[1] || !payload[2]) {
            throw new Error("unsupported_envelope: invalid legacy query envelope");
        }
        var key = payload[0];
        var decrypted = CryptoJS.AES.decrypt(payload[1], CryptoJS.enc.Utf8.parse(key), {
            iv: CryptoJS.enc.Base64.parse(payload[2]),
        });
        return decrypted.toString(CryptoJS.enc.Utf8);
    }

    function encryptVariable(data) {
        try {
            if (rsaPublicKey && aesKeyPool.length > 0) {
                return hybridEncrypt(String(data));
            }
            // Pool can briefly be empty under parallel encrypts; kick refill and retry once.
            if (rsaPublicKey) {
                refillPool();
                if (aesKeyPool.length > 0) {
                    return hybridEncrypt(String(data));
                }
            }
        } catch (err) {
            if (typeof console !== "undefined" && console.warn) {
                console.warn("Hybrid encrypt failed, falling back is disabled for security", err);
            }
            throw err;
        }
        throw new Error("Payload encryption not initialized");
    }

    function decryptVariable(msgString) {
        // jQuery may already have parsed a plaintext JSON object body.
        if (msgString != null && typeof msgString === "object") {
            return JSON.stringify(msgString);
        }
        if (typeof msgString !== "string") {
            return msgString;
        }
        var stripped = msgString.replace(/^\s+/, "");
        // Plaintext JSON response (APIs with no v2 request context).
        if (stripped.charAt(0) === "{" || stripped.charAt(0) === "[") {
            return msgString;
        }
        if (msgString.indexOf("v2.") === 0) {
            var plain = hybridDecrypt(msgString);
            if (plain == null) {
                throw new Error("unsupported_envelope: invalid hybrid payload");
            }
            return plain;
        }
        // Transport path: never accept KEY.CIPHERTEXT.IV (attacker-chosen key).
        throw new Error("unsupported_envelope: legacy key envelope not accepted");
    }

    /**
     * Decrypt iframe query-string values (e.g. meta_data). Prefers hybrid;
     * allows compact legacy only for this non-transport use case.
     */
    function decryptEmbedQueryValue(msgString) {
        try {
            return decryptVariable(msgString);
        } catch (err) {
            if (typeof msgString === "string" && msgString.indexOf("v2.") !== 0) {
                return legacyDecrypt(msgString);
            }
            throw err;
        }
    }

    function ensurePayloadEncryptionReady() {
        return ensureInitialized().then(function () {
            if (aesKeyPool.length > 0) {
                return true;
            }
            return refillPool().then(function () {
                if (aesKeyPool.length === 0) {
                    throw new Error("Unable to prepare hybrid encryption keys");
                }
                return true;
            });
        });
    }

    global.EasyChatPayloadCrypto = {
        initPayloadEncryption: initPayloadEncryption,
        ensurePayloadEncryptionReady: ensurePayloadEncryptionReady,
        encryptVariable: encryptVariable,
        decryptVariable: decryptVariable,
        decryptEmbedQueryValue: decryptEmbedQueryValue,
        hybridEncrypt: hybridEncrypt,
        hybridDecrypt: hybridDecrypt,
        // Query-string only — do not use for XHR chatbot/console transport.
        legacyEncrypt: legacyEncrypt,
        legacyDecrypt: legacyDecrypt,
    };

    if (global.EASYCHAT_PAYLOAD_PUBLIC_KEY) {
        ensurePayloadEncryptionReady().catch(function (err) {
            if (typeof console !== "undefined" && console.warn) {
                console.warn("Payload encryption init failed", err);
            }
        });
    }
})(window);
