package web

import (
	_ "embed"
	"strings"
)

// Cornflower 1.2.0 from menma-design, commit 5918eef7e00134a3729955549de3f162c006be43.
//
//go:embed cornflower.css
var cornflowerCSS string

//go:embed forms.css
var formsCSS string

func themedForm(page string) string {
	return strings.Replace(page, "/* theme */", cornflowerCSS+"\n"+formsCSS, 1)
}
