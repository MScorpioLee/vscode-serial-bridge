import importlib.util
from pathlib import Path
import unittest
spec = importlib.util.spec_from_file_location('list_jlinks', Path(__file__).parents[1] / 'helpers/list_jlinks.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class JLinkDescriptors(unittest.TestCase):
    def test_serial_normalization_and_nested_hub_isolation(self):
        probe = {'idVendor':0x1366,'idProduct':0x101,'USB Product Name':'J-Link','USB Serial Number':'000601012352'}
        hub = {'idVendor':0x05ac,'idProduct':1,'USB Product Name':'USB Hub','USB Serial Number':'001','IORegistryEntryChildren':[probe]}
        self.assertEqual(module.scan([hub]), [{'uid':'601012352','label':'J-Link · 601012352','vid':0x1366,'pid':0x101}])
    def test_other_segger_devices_and_invalid_serials_are_not_jlinks(self):
        values = []
        for product, uid, vid in [('J-Trace','0123',0x1366),('J-Link','0000',0x1366),('J-Link','001\n23',0x1366),('J-Link','ABC',0x1366),('J-Link','123',0x1234)]:
            values.append({'idVendor':vid,'idProduct':1,'USB Product Name':product,'USB Serial Number':uid})
        self.assertEqual(module.scan(values), [])
