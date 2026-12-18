import sys
import base64
import json
import random
import string
import logging
from Crypto.Cipher import AES
from Crypto import Random

from EasyChatApp.payload_crypto import (
    hybrid_decrypt_request,
    hybrid_encrypt_response,
    is_v2_payload,
)

BLOCK_SIZE = 16

logger = logging.getLogger(__name__)

extra = {'AppName': 'EasyChat', 'user_id': 'None', 'source': 'None', 'channel': 'None', 'bot_id': 'None'}

UNSUPPORTED_ENVELOPE = "unsupported_envelope"


def encrypt_transport_response(response_dict, allow_plaintext=False):
    """
    Encrypt a console/API response with hybrid v2 when request AES context exists.

    allow_plaintext=True: empty-body keepalives / GETs that never decrypted a
    request may return a JSON object body.
    allow_plaintext=False: refuse plaintext (sensitive intent/console data).
    """
    from rest_framework.response import Response

    custom_encrypt_obj = CustomEncrypt()
    payload = custom_encrypt_obj.encrypt(json.dumps(response_dict))
    if isinstance(payload, str):
        stripped = payload.lstrip()
        if stripped[:1] in "{[":
            if not allow_plaintext:
                logger.error(
                    "transport encrypt: refusing plaintext response (no v2 context)",
                    extra=extra,
                )
                return Response(
                    data={"status": 500, "error": "encryption_context_missing"},
                    status=500,
                )
            return Response(data=json.loads(payload))
    return Response(data=payload)


def require_v2_json_string(raw):
    """Reject non-string / already-parsed plain JSON request fields."""
    if not isinstance(raw, str):
        raise ValueError("%s: plaintext not accepted" % UNSUPPORTED_ENVELOPE)
    return DecryptVariable(raw)


def pad(data, block_size):
    padding_length = block_size - (len(data) % block_size)
    padding = bytes([padding_length]) * padding_length
    return data + padding


def unpad(data_string):
    return data_string[:-ord(data_string[len(data_string) - 1:])]


def aes256encrypt(raw, password, iv):
    raw = pad(raw.encode("utf-8"), BLOCK_SIZE)
    cipher = AES.new(password.encode("utf-8"), AES.MODE_CBC, iv)
    return base64.b64encode(cipher.encrypt(raw)).decode("utf-8")


def aes256decrypt(enc, password, iv):
    enc = base64.b64decode(enc)
    cipher = AES.new(password.encode("utf-8"), AES.MODE_CBC, iv)
    return unpad(cipher.decrypt(enc)).decode("utf-8")


def generate_random_key(length):
    return ''.join(random.choice(string.ascii_uppercase + string.ascii_lowercase + string.digits) for _ in range(length))


def _is_legacy_wire_format(encrypted_text):
    """True only for KEY.CIPHERTEXT.IV — not plain JSON request bodies."""
    if not isinstance(encrypted_text, str):
        return False
    stripped = encrypted_text.lstrip()
    if stripped.startswith("{") or stripped.startswith("["):
        return False
    parts = encrypted_text.split(".")
    return len(parts) == 3 and all(parts)


def local_encrypt_value(text, key):
    try:
        password, iv = key.split(".")
        iv = base64.b64decode(iv.encode("utf-8"))
        return aes256encrypt(text, password, iv)
    except Exception as e:
        exc_type, exc_obj, exc_tb = sys.exc_info()
        logger.error("encrypt_value: %s %s", str(e), str(exc_tb.tb_lineno), extra=extra)
        pass
    return ""


def local_decrypt_value(encryted_data, key):
    try:
        password, iv = key.split(".")
        iv = base64.b64decode(iv.encode("utf-8"))
        return aes256decrypt(encryted_data, password, iv)
    except Exception as e:
        exc_type, exc_obj, exc_tb = sys.exc_info()
        logger.warning("decrypt_value: %s %s", str(e), str(exc_tb.tb_lineno), extra=extra)
        pass
    return ""


def DecryptVariable(data):
    """
    Chatbot transport decrypt (EasyChatApp + CustomApp chatbot APIs).

    - Accepts hybrid v2 envelopes only.
    - Rejects plaintext JSON bodies (downgrade path).
    - Rejects legacy KEY.CIPHERTEXT.IV (attacker-chosen key).
    - Passes through non-envelope scalars (nested fields already inside a
      decrypted outer v2 JSON body, e.g. login username/password).
    """
    if data is None or not isinstance(data, str):
        return data

    # Form/urlencoded clients can leave incidental surrounding whitespace.
    stripped = data.strip()
    if stripped.startswith("{") or stripped.startswith("["):
        raise ValueError("%s: plaintext not accepted" % UNSUPPORTED_ENVELOPE)

    if is_v2_payload(stripped):
        return CustomEncrypt().decrypt(stripped)

    if _is_legacy_wire_format(stripped):
        raise ValueError(
            "%s: legacy key envelope not accepted" % UNSUPPORTED_ENVELOPE
        )

    # Already-decrypted nested scalar (not an encrypted envelope).
    return stripped


class CustomEncrypt:

    def __init__(self):
        self.key = generate_random_key(16)
        self.iv = Random.new().read(AES.block_size)

    def encrypt(self, plain_text):
        """
        Chatbot transport encrypt for API responses.

        Prefer hybrid v2 using the AES key from a prior request decrypt on this
        worker thread (key never chosen by the server / never placed in payload).

        When there is no v2 request context (empty-body keepalives / template
        GETs that never decrypted a request), return the plaintext JSON string.
        Never fall back to KEY.CIPHERTEXT.IV (attacker-chosen key). Callers that
        must reject missing context should catch nothing here and instead validate
        the request envelope via DecryptVariable first.
        """
        hybrid = hybrid_encrypt_response(plain_text)
        if hybrid is not None:
            return hybrid
        logger.warning(
            "transport encrypt: no v2 request context; returning plaintext response",
            extra=extra,
        )
        return plain_text

    def encrypt_at_rest(self, plain_text):
        """Stored secrets / API packet logs only — not used for chatbot transport."""
        encrypted_str = aes256encrypt(plain_text, self.key, self.iv)
        return ".".join([self.key, encrypted_str, base64.b64encode(self.iv).decode("utf-8")])

    def decrypt(self, encrypted_text):
        """Chatbot transport decrypt — hybrid v2 only."""
        if is_v2_payload(encrypted_text):
            return hybrid_decrypt_request(encrypted_text)
        raise ValueError(
            "%s: legacy or unknown transport envelope rejected" % UNSUPPORTED_ENVELOPE
        )

    def decrypt_at_rest(self, encrypted_text):
        """Decrypt values stored via encrypt_at_rest (KEY.CIPHERTEXT.IV)."""
        if not isinstance(encrypted_text, str):
            return encrypted_text
        if is_v2_payload(encrypted_text):
            return hybrid_decrypt_request(encrypted_text)
        if not _is_legacy_wire_format(encrypted_text):
            return encrypted_text
        key, ciphertext, iv = encrypted_text.split(".")
        iv = base64.b64decode(iv.encode("utf-8"))
        return aes256decrypt(ciphertext.encode("utf-8"), key, iv)
