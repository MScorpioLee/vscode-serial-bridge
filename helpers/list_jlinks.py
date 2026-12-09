"""Discover macOS J-Link USB descriptors without opening a debug probe."""
import json
import plistlib
import re
import subprocess


def scan(nodes):
    found = {}
    def visit(node):
        product = str(node.get('USB Product Name') or node.get('IORegistryEntryName') or '')
        serial = node.get('USB Serial Number')
        if (node.get('idVendor') == 0x1366 and 'idProduct' in node
                and re.search(r'j[- ]?link', product, re.IGNORECASE)
                and isinstance(serial, str) and re.fullmatch(r'[0-9]{1,20}', serial)
                and int(serial) > 0):
            uid = str(int(serial))
            found[uid] = {'uid':uid, 'label':f'{product} · {uid}',
                          'vid':node['idVendor'], 'pid':node['idProduct']}
        for child in node.get('IORegistryEntryChildren', []):
            visit(child)
    for node in nodes:
        visit(node)
    return sorted(found.values(), key=lambda value:int(value['uid']))


if __name__ == '__main__':
    data = subprocess.check_output(['ioreg', '-a', '-r', '-c', 'IOUSBHostDevice'], timeout=5)
    print(json.dumps(scan(plistlib.loads(data)), ensure_ascii=True))
