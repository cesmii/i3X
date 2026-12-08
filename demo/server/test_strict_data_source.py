import os
import unittest
from fastapi.testclient import TestClient

import app as server


class TestStrictDataSource(unittest.TestCase):
    """A data source that fails to start stops the server unless strict mode is turned off."""

    def setUp(self):
        self._config = server.config
        self._app_config = server.app_config
        server.config = {"data_source": {"type": "no-such-source", "config": {}}}
        server.app_config = {}
        os.environ.pop("I3X_STRICT_DATA_SOURCE", None)

    def tearDown(self):
        server.config = self._config
        server.app_config = self._app_config
        os.environ.pop("I3X_STRICT_DATA_SOURCE", None)

    def assertRefusesToStart(self):
        with self.assertRaises(Exception):
            with TestClient(server.app):
                pass

    def assertFallsBackToMock(self):
        with TestClient(server.app) as client:
            self.assertEqual(client.get("/namespaces").status_code, 200)

    def test_strict_by_default(self):
        self.assertRefusesToStart()

    def test_config_opt_out_falls_back_to_mock(self):
        server.app_config = {"strict_data_source": False}
        self.assertFallsBackToMock()

    def test_env_opt_out_falls_back_to_mock(self):
        os.environ["I3X_STRICT_DATA_SOURCE"] = "0"
        self.assertFallsBackToMock()

    def test_env_overrides_config(self):
        server.app_config = {"strict_data_source": False}
        os.environ["I3X_STRICT_DATA_SOURCE"] = "1"
        self.assertRefusesToStart()


if __name__ == "__main__":
    unittest.main()
