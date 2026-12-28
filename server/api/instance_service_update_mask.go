package api

import (
	"context"
	"strings"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/reflect/protoreflect"

	apipb "github.com/usememos/memos/proto/gen/api"
)

// applyInstanceSettingUpdateMask returns the setting that an update with a mask
// asks for: the stored setting as GetInstanceSetting returns it, with the
// fields the mask names taken from the request. The result is then saved as a
// whole setting, so a masked update passes the same checks as a client that
// reads the setting, changes those fields and sends it back. Write-only
// credentials are empty in what is read, which keeps the stored ones.
//
// Paths are relative to the setting, such as general_setting.custom_profile.title,
// which is also how the REST gateway names the fields of a body sent without a
// mask. A list or a map is replaced whole. The path of the value itself, such as
// general_setting, replaces the whole setting, and name is ignored.
func (s *APIService) applyInstanceSettingUpdateMask(ctx context.Context, key string, update *apipb.InstanceSetting, paths []string) (*apipb.InstanceSetting, error) {
	valueField := update.ProtoReflect().Descriptor().Fields().ByName(protoreflect.Name(strings.ToLower(key) + "_setting"))
	if valueField == nil {
		// The setting has no API value; the update is refused when it is validated.
		return update, nil
	}

	replaceValue := false
	fieldPaths := make([][]protoreflect.FieldDescriptor, 0, len(paths))
	for _, path := range paths {
		if path == "name" {
			continue
		}
		segments := strings.Split(path, ".")
		if segments[0] != string(valueField.Name()) {
			return nil, status.Errorf(codes.InvalidArgument, "invalid update path for %s: %s", update.Name, path)
		}
		if len(segments) == 1 {
			replaceValue = true
			continue
		}
		fields, err := resolveFieldPath(valueField.Message(), segments[1:])
		if err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "invalid update path for %s: %s: %v", update.Name, path, err)
		}
		fieldPaths = append(fieldPaths, fields)
	}
	if replaceValue {
		return update, nil
	}

	merged, err := s.getInstanceSettingByName(ctx, update.Name, &instanceSettingCaller{})
	if err != nil {
		return nil, err
	}
	target := merged.ProtoReflect().Mutable(valueField).Message()
	source := update.ProtoReflect().Get(valueField).Message()
	for _, fields := range fieldPaths {
		copyFieldPath(target, source, fields)
	}
	return merged, nil
}

// resolveFieldPath finds the fields that the segments of an update path name,
// starting in message. Only the last segment may name a list, a map or a scalar.
func resolveFieldPath(message protoreflect.MessageDescriptor, segments []string) ([]protoreflect.FieldDescriptor, error) {
	fields := make([]protoreflect.FieldDescriptor, 0, len(segments))
	for i, segment := range segments {
		if message == nil {
			return nil, errors.Errorf("%s is replaced whole and has no fields to name", segments[i-1])
		}
		field := message.Fields().ByName(protoreflect.Name(segment))
		if field == nil {
			return nil, errors.Errorf("unknown field %s", segment)
		}
		fields = append(fields, field)
		message = nil
		if !field.IsList() && !field.IsMap() {
			message = field.Message()
		}
	}
	return fields, nil
}

// copyFieldPath sets the field that fields lead to in target to its value in
// source. A field that source does not have is cleared.
func copyFieldPath(target, source protoreflect.Message, fields []protoreflect.FieldDescriptor) {
	last := len(fields) - 1
	for _, field := range fields[:last] {
		source = source.Get(field).Message()
	}
	leaf := fields[last]
	if !source.Has(leaf) {
		// Clearing must not create the messages on the way to the field.
		for _, field := range fields[:last] {
			if !target.Has(field) {
				return
			}
			target = target.Get(field).Message()
		}
		target.Clear(leaf)
		return
	}
	for _, field := range fields[:last] {
		target = target.Mutable(field).Message()
	}
	target.Set(leaf, source.Get(leaf))
}
