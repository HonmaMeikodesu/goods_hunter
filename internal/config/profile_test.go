package config

import "testing"

func TestProfileEndpoints(t *testing.T) {
	m := Mobile{RemoteBrowsers: map[string]string{"a": "127.0.0.1:19100", "b": "127.0.0.1:19101"}}
	for _, invalid := range []map[string]string{
		{"other": "127.0.0.1:19102"}, {"a": "0.0.0.0:19102"}, {"a": "127.0.0.1:19101"},
		{"a": "127.0.0.1:19102", "b": "127.0.0.1:19102"},
	} {
		m.ProfileCollectors = invalid
		if m.validateProfiles() == nil {
			t.Fatal("accepted unpaired, public or duplicate endpoint")
		}
	}
	m.ProfileCollectors = map[string]string{"a": "127.0.0.1:19102"}
	if err := m.validateProfiles(); err != nil {
		t.Fatal(err)
	}
}
