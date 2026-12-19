import unittest
from tempfile import TemporaryDirectory
import numpy as np
from adapter import Adapter, inject


class TestAdapter(unittest.TestCase):
    def test_isolation_and_fit(self):
        with TemporaryDirectory() as d:
            path = d + "/hidden.db"
            a = Adapter(path, "rev", 7, 3, 2)
            h = np.array([1., 0., 0.])
            self.assertIs(inject(h, a.prefetch("A", ["1"])), h)
            a.learn("A", "1", h, [1, 0])
            a.fit("A", np.eye(2), [[0, 1, 0], [0, 0, 1]])
            a.db.close()
            a = Adapter(path, "rev", 7, 3, 2)
            batch = a.prefetch("A", ["1"])
            self.assertGreater(inject(h, batch)[1], .19)
            np.testing.assert_array_equal(inject(-h, batch), -h)
            self.assertIsNone(a.prefetch("B", ["1"]))
            self.assertIsNone(a.prefetch("A", []))
            with self.assertRaises(ValueError):
                a.learn("A", "2", h, [np.nan, 0])
            a.db.close()
            b = Adapter(path, "rev", 8, 3, 2)
            self.assertIsNone(b.prefetch("A", ["1"]))
            b.db.close()


    def test_transformer(self):
        import torch
        from adapter import consolidate, recall
        torch.manual_seed(7)
        with TemporaryDirectory() as d:
            a = Adapter(d + "/h.db", "tiny", 0, 8, 2)
            layer = torch.nn.TransformerEncoderLayer(8, 2, 16, batch_first=True).eval()
            layer.requires_grad_(False)
            prompt = torch.randn(1, 3, 8)
            enriched = torch.cat((torch.randn(1, 2, 8), prompt), dim=1)
            bare = lambda: layer(prompt)
            teacher = lambda: layer(enriched)
            with torch.inference_mode():
                before = bare()
                target = teacher()[0, -1]
            consolidate(a, "A", layer, [("m1", [1, 0], bare, teacher)])
            out = recall(a, "A", ["m1"], layer, "cpu", bare)
            self.assertLess(float((out[0,-1]-target).norm()), float((before[0,-1]-target).norm()))
            for scope, ids in [("A", []), ("B", ["m1"])]:
                self.assertTrue(torch.equal(before, recall(a, scope, ids, layer, "cpu", bare)))
            with self.assertRaises(ZeroDivisionError):
                recall(a, "A", ["m1"], layer, "cpu", lambda: 1/0)
            self.assertFalse(layer._forward_hooks)
            a.db.close()


if __name__ == "__main__":
    unittest.main()
