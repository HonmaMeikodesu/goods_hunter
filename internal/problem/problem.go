package problem

type Code string

func (c Code) Error() string { return string(c) }

// PhoneSearchRejection carries a sanitized validation message for the mobile API.
type PhoneSearchRejection string

func (r PhoneSearchRejection) Error() string { return string(r) }
func (r PhoneSearchRejection) Unwrap() error { return PhoneSearchMismatch }

const (
	InvalidLogin             Code = "010102"
	ExpiredLogin             Code = "010103"
	WrongPassword            Code = "030301"
	UserExists               Code = "030401"
	InvalidCode              Code = "030402"
	TaskNotFound             Code = "030502"
	TaskPermission           Code = "030503"
	DuplicateTask            Code = "030504"
	InvalidRequest           Code = "040001"
	ConnectionCode           Code = "040003"
	PhoneSearchMismatch      Code = "040004"
	PriceTrackingLink        Code = "040005"
	PriceTrackInterval       Code = "040006"
	RemoteBrowserUnavailable Code = "040007"
	FCUnavailable            Code = "040008"
	ContainerUnavailable     Code = "040009"
)
