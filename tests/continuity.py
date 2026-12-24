"""本地伪造时钟序列和服务响应，不读真实密钥、不投递。"""
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"/"continuity"))
import monitor
import rotate

class Continuity(unittest.TestCase):
    def test_dedup(self):
        sent=[]
        monitor.exercise("a"*16,lambda issues,run:sent.append((bool(issues),run)))
        self.assertEqual(sent,[(True,"a"*16),(False,"a"*16)])
        with self.assertRaises(ValueError):
            monitor.exercise("",self.fail)

    def test_counters(self):
        s=monitor.counters('ioa_pool_waiting 4\nioa_request_ms_count{action="other",status="200"} 50\nioa_request_ms_count{action="other",status="503"} 8\nioa_request_ms_count{action="login",status="429"} 30')
        self.assertEqual(s,dict(requests=88,failed=8,limited=30,waiting=4))
        self.assertEqual(len(monitor.assess(dict(requests=1,failed=0,limited=0),s)),3)
        self.assertEqual(monitor.assess(s,dict(requests=1,failed=0,limited=0,waiting=0)),[])
        with self.assertRaises(ValueError):
            monitor.counters("")

    def test_retention(self):
        names=[f"ioa-202612{d:02}T020000Z-abcdefgh" for d in range(1,25)]
        keep=rotate.retained(names)
        self.assertTrue(set(names[-7:]) <= keep)
        self.assertLess(len(keep), len(names))
        self.assertIn(names[-1],keep)

if __name__=="__main__":
    unittest.main()
