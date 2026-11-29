#!/usr/bin/env python3
"""Regenerates pix-vectors.json: static Pix payloads built here by a separate implementation (TLV in Python, CRC from
the standard library's binascii.crc_hqx, which is CRC-16/CCITT-FALSE with the initial value passed in), so the JavaScript
in assets/hooks.js is checked against code that shares nothing with it. All keys, names and amounts are synthetic.
Run: python3 gen-pix-vectors.py > pix-vectors.json
"""
import binascii
import json


def tlv(tag, value):
    assert len(value) <= 99
    return f"{tag}{len(value):02d}{value}"


def build(key, name, city, amount=None, txid="***", text=None):
    mai = tlv("00", "br.gov.bcb.pix") + tlv("01", key) + (tlv("02", text) if text else "")
    body = tlv("00", "01") + tlv("26", mai) + tlv("52", "0000") + tlv("53", "986")
    if amount:
        body += tlv("54", amount)
    body += tlv("58", "BR") + tlv("59", name) + tlv("60", city) + tlv("62", tlv("05", txid)) + "6304"
    return body + format(binascii.crc_hqx(body.encode("ascii"), 0xFFFF), "04X")


KEYS = [
    "123e4567-e12b-12d1-a456-426655440000",
    "0b8c1a2e-5f3d-4a6b-9c7e-1d2f3a4b5c6d",
    "loja@example.com",
    "pedidos.teste@example.org",
    "+5511912345678",
    "12345678901234",
]
cases = []
i = 0
for key in KEYS:
    for amount, txid, text in [(None, "***", None), ("15.50", "PED0001", "Pedido 42"), ("0.01", "***", None), ("1234.56", "ABC123xyz", "Pedido AB12CD")]:
        if len(cases) >= 22:
            break
        name = ["Loja Teste", "Fulano de Tal", "Marmita da Ana", "Casa do Pao"][i % 4]
        city = ["SAO PAULO", "BRASILIA", "RECIFE"][i % 3]
        i += 1
        cases.append({"payee": key, "name": name, "city": city, "amount": amount, "txid": txid, "text": text, "payload": build(key, name, city, amount, txid, text)})
print(json.dumps({"crcCheck123456789": format(binascii.crc_hqx(b"123456789", 0xFFFF), "04X"), "cases": cases}, indent=1))
